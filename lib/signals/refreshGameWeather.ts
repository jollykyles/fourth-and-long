import "server-only";
import { getTeamVenue } from "@/lib/espn/venues";
import { geocodeCity, getKickoffForecast } from "@/lib/weather/openMeteo";
import { allEspnProTeamIds, espnProTeamIdToSleeperAbbr } from "@/lib/espn/proTeams";
import { getEspnProTeamSchedules } from "@/lib/espn/proTeamSchedules";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";
import { createAdminClient } from "@/lib/supabase/admin";
import { mapWithConcurrency } from "@/lib/concurrency";

const FETCH_CONCURRENCY = 8;

export interface RefreshGameWeatherResult {
  venuesRefreshed: number;
  gamesProcessed: number;
  rowsWritten: number;
}

// Static reference data (stadiums don't move mid-season) — refreshed every
// call anyway since it's cheap (32 team-venue lookups + geocoding only for
// outdoor venues) and this avoids needing a second, separately-scheduled
// job just for something this small.
async function refreshVenues(seasonYear: number): Promise<number> {
  const admin = createAdminClient();
  const teamIds = allEspnProTeamIds();

  const rows = await mapWithConcurrency(teamIds, FETCH_CONCURRENCY, async (proTeamId) => {
    const abbr = espnProTeamIdToSleeperAbbr(proTeamId);
    if (!abbr) return null;
    try {
      const venue = await getTeamVenue(proTeamId, seasonYear);
      if (!venue) return null;
      const coords = venue.indoor ? null : await geocodeCity(venue.city, venue.state);
      return {
        nfl_team: abbr,
        indoor: venue.indoor,
        city: venue.city,
        state: venue.state,
        latitude: coords?.latitude ?? null,
        longitude: coords?.longitude ?? null,
        fetched_at: new Date().toISOString(),
      };
    } catch (err) {
      console.error(`refreshVenues: team ${proTeamId} (${abbr}) failed`, err);
      return null;
    }
  });

  const validRows = rows.filter((r): r is NonNullable<typeof r> => r !== null);
  if (validRows.length > 0) {
    const { error } = await admin.from("nfl_team_venues").upsert(validRows, { onConflict: "nfl_team" });
    if (error) throw new Error(`Failed to upsert nfl_team_venues: ${error.message}`);
  }
  return validRows.length;
}

export async function refreshGameWeather(): Promise<RefreshGameWeatherResult> {
  const admin = createAdminClient();
  const nflState = await getNflState();
  const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];
  const seasonYear = Number(nflState.season);

  const venuesRefreshed = await refreshVenues(seasonYear);

  const { data: venueRows } = await admin.from("nfl_team_venues").select("nfl_team, indoor, latitude, longitude");
  const venueByTeam = new Map((venueRows ?? []).map((v) => [v.nfl_team, v]));

  const schedules = await getEspnProTeamSchedules(seasonYear);

  interface GameRow {
    season: string;
    season_type: string;
    week: number;
    nfl_team: string;
    opponent: string;
    is_home: boolean;
    kickoff_at: string;
    is_dome: boolean;
    temperature_f: number | null;
    wind_mph: number | null;
    precipitation_chance: number | null;
    fetched_at: string;
  }

  // Walk every team's entry for the current week; only process the HOME
  // side of each matchup once (the away team's own entry for the same
  // game is skipped here and filled in as a mirrored row below), same
  // "one row per team, both sides share the same underlying game" shape
  // as lib/odds/refreshOdds.ts.
  //
  // Known gap, not yet handled: a real international game (e.g. the 2026
  // SF@LAR game in Melbourne) is still keyed to the designated "home"
  // team's actual home stadium here — lib/espn/proTeamSchedules.ts's
  // proTeamSchedules_wl view carries no neutral-site flag at all (confirmed
  // via a real capture; only apis/personalized/v2/scoreboard/header's
  // separate `neutralSite` field has it, a different endpoint this file
  // doesn't otherwise need). Rare enough (1-5 games/season) that this is
  // an accepted, documented limitation rather than pulling in a second
  // schedule source just to guard a handful of games — the weather stored
  // for those specific games is simply wrong, not missing.
  const homeGames: Array<{ homeAbbr: string; awayAbbr: string; kickoffMs: number }> = [];
  for (const proTeamId of allEspnProTeamIds()) {
    const abbr = espnProTeamIdToSleeperAbbr(proTeamId);
    if (!abbr) continue;
    const opponent = schedules.opponentByProTeamId.get(proTeamId)?.get(nflState.week);
    if (!opponent || !opponent.isHome) continue;
    const awayAbbr = espnProTeamIdToSleeperAbbr(opponent.opponentProTeamId);
    if (!awayAbbr) continue;
    homeGames.push({ homeAbbr: abbr, awayAbbr, kickoffMs: opponent.kickoffMs });
  }

  const rows = await mapWithConcurrency(homeGames, FETCH_CONCURRENCY, async (game): Promise<GameRow[]> => {
    const venue = venueByTeam.get(game.homeAbbr);
    const fetchedAt = new Date().toISOString();
    const kickoffAt = new Date(game.kickoffMs).toISOString();

    if (!venue || venue.indoor) {
      const base = {
        season: nflState.season,
        season_type: seasonType,
        week: nflState.week,
        kickoff_at: kickoffAt,
        is_dome: true,
        temperature_f: null,
        wind_mph: null,
        precipitation_chance: null,
        fetched_at: fetchedAt,
      };
      return [
        { ...base, nfl_team: game.homeAbbr, opponent: game.awayAbbr, is_home: true },
        { ...base, nfl_team: game.awayAbbr, opponent: game.homeAbbr, is_home: false },
      ];
    }

    if (venue.latitude === null || venue.longitude === null) return [];

    try {
      const forecast = await getKickoffForecast(venue.latitude, venue.longitude, game.kickoffMs);
      const base = {
        season: nflState.season,
        season_type: seasonType,
        week: nflState.week,
        kickoff_at: kickoffAt,
        is_dome: false,
        temperature_f: forecast?.temperatureF ?? null,
        wind_mph: forecast?.windMph ?? null,
        precipitation_chance: forecast?.precipitationChance ?? null,
        fetched_at: fetchedAt,
      };
      return [
        { ...base, nfl_team: game.homeAbbr, opponent: game.awayAbbr, is_home: true },
        { ...base, nfl_team: game.awayAbbr, opponent: game.homeAbbr, is_home: false },
      ];
    } catch (err) {
      console.error(`refreshGameWeather: forecast failed for ${game.homeAbbr}`, err);
      return [];
    }
  });

  const flatRows = rows.flat();
  if (flatRows.length > 0) {
    const { error } = await admin.from("game_weather").upsert(flatRows, { onConflict: "season,season_type,week,nfl_team" });
    if (error) throw new Error(`Failed to upsert game_weather: ${error.message}`);
  }

  return { venuesRefreshed, gamesProcessed: homeGames.length, rowsWritten: flatRows.length };
}

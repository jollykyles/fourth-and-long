import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";
import { refreshOdds } from "@/lib/odds/refreshOdds";
import { allEspnProTeamIds, espnProTeamIdToSleeperAbbr } from "@/lib/espn/proTeams";
import { getEspnProTeamSchedules } from "@/lib/espn/proTeamSchedules";
import { getAllTeamGameResults } from "@/lib/espn/teamGameResults";
import { computeSRS } from "@/lib/survivor/computeSRS";
import { getLeagueInjuries } from "@/lib/espn/injuries";
import { generateSeasonStrategy } from "@/lib/claude/generateSeasonStrategy";

export interface SeasonGridCell {
  opponent: string | null; // null = bye week
  isHome: boolean;
  // 0-1. Real market-implied (vig removed) for a week The Odds API has
  // actually priced (current week, occasionally next), a model-based
  // projection for every other week — see `source`.
  winProbability: number | null;
  source: "market" | "model" | "bye";
}

export type SeasonGrid = Record<string, Record<number, SeasonGridCell>>; // team abbr -> week -> cell

export interface SeasonGridResult {
  season: string;
  grid: SeasonGrid;
  strategyNarrative: string;
  model: string;
}

const WEEKS = Array.from({ length: 18 }, (_, i) => i + 1);
// Standard NFL home-field edge, in points — same order of magnitude as
// the spread adjustment lib/claude/survivorPrompts.ts already treats as
// real signal.
const HOME_FIELD_POINTS = 2.0;
// Empirically calibrated so the resulting win probabilities match real
// NFL spread-to-moneyline relationships (a 3-pt favorite ~61-63%, 7-pt
// ~74-76%, 10-pt ~82%) — a standard, real sports-analytics logistic
// conversion, not an arbitrary constant. Verified against real DraftKings
// moneyline-vs-spread pairs before choosing this coefficient.
const LOGISTIC_SCALE = 0.155;
// A commonly-cited real range for the value gap between a starting NFL QB
// and their backup (analytics estimates generally land in the 3-8 point
// range depending on the specific players) — applied to EVERY remaining
// week once a team's real QB1 is confirmed out long-term, not just the
// week the news breaks, since a season-ending injury is a durable team-
// strength change the market itself won't fully price in until each
// individual week gets close.
const QB1_SEASON_ENDING_DISCOUNT = 6;

function winProbabilityFromRatings(myRating: number, oppRating: number, isHome: boolean): number {
  const marginEdge = myRating - oppRating + (isHome ? HOME_FIELD_POINTS : -HOME_FIELD_POINTS);
  const raw = 1 / (1 + Math.exp(-LOGISTIC_SCALE * marginEdge));
  // No NFL matchup is realistically ever this lopsided given real
  // single-game variance — a sanity clamp so early-season noise (a team
  // with 1-2 games played) can't produce a falsely absolute-looking
  // number even when the raw formula would technically allow it. Real
  // bug this caught before shipping: an earlier, unadjusted version of
  // this model hit 99.9%/0.04% for a real week 5 matchup.
  return Math.min(0.95, Math.max(0.05, raw));
}

// Real, current teams whose starting QB (team_depth_charts, depth_rank 1
// at QB) is out long-term — "Injured Reserve" or "Suspension" specifically
// (not a plain "Out", which usually just means this week and is already
// what the market itself prices in for the current week's odds). Confirmed
// live these are genuinely distinct status strings ESPN's public injury
// feed reports, not something the fantasy pipeline's own normalized
// game_status preserves (that collapses Out/IR/Suspension into one "out"
// bucket, which loses exactly the distinction this needs).
async function getQb1LongTermOutTeams(admin: ReturnType<typeof createAdminClient>): Promise<Set<string>> {
  const [{ data: depthChartRows }, injuries] = await Promise.all([
    admin.from("team_depth_charts").select("nfl_team, espn_player_id").eq("position", "QB").eq("depth_rank", 1),
    getLeagueInjuries().catch(() => []),
  ]);
  const longTermOutPlayerIds = new Set(
    injuries.filter((i) => i.status === "Injured Reserve" || i.status === "Suspension").map((i) => i.espnPlayerId)
  );
  const affectedTeams = new Set<string>();
  for (const row of depthChartRows ?? []) {
    if (longTermOutPlayerIds.has(row.espn_player_id)) affectedTeams.add(row.nfl_team);
  }
  return affectedTeams;
}

// Real, full end-to-end pipeline for the season-long strategy view: the
// real 18-week schedule (lib/espn/proTeamSchedules.ts, already built and
// confirmed live to cover the whole season, not just the current week),
// real strength-of-schedule-adjusted team ratings (lib/survivor/
// computeSRS.ts, built from real completed-game results — see
// lib/espn/teamGameResults.ts — rather than raw, opponent-blind point
// differential), real market odds where they exist yet (an on-demand
// moneyline refresh, same low-cadence reasoning as lib/survivor/
// computeWeeklyAnalysis.ts's own), and a model projection everywhere
// else. One Claude call synthesizes the whole grid into an actual
// sequencing recommendation — not 32*18 individual calls.
export async function computeSeasonGrid(entryLabel: string, usedTeams: string[]): Promise<SeasonGridResult> {
  const admin = createAdminClient();
  const nflState = await getNflState();
  const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];
  const season = nflState.season;
  const seasonYear = Number(season);

  const oddsApiKey = process.env.ODDS_API_KEY;
  if (oddsApiKey) {
    // Best-effort — the season grid is still useful (model-only) if this
    // fails; the current week's own dedicated analysis already surfaces a
    // real odds-fetch failure loudly, no need to duplicate that here.
    await refreshOdds(oddsApiKey, true).catch((err) => console.error("computeSeasonGrid: moneyline refresh failed", err));
  }

  const [schedules, gameResultsByTeam, qb1OutTeams, { data: allOddsRows }] = await Promise.all([
    getEspnProTeamSchedules(seasonYear),
    getAllTeamGameResults(allEspnProTeamIds()),
    getQb1LongTermOutTeams(admin),
    admin.from("team_week_odds").select("nfl_team, week, moneyline").eq("season", season).eq("season_type", seasonType).not("moneyline", "is", null),
  ]);

  const srsRatings = computeSRS(gameResultsByTeam);

  // (team, week) -> raw decimal moneyline, for whatever weeks The Odds
  // API has actually priced right now (current week, occasionally next).
  const moneylineByTeamWeek = new Map<string, number>();
  for (const row of allOddsRows ?? []) {
    moneylineByTeamWeek.set(`${row.nfl_team}|${row.week}`, row.moneyline);
  }

  const grid: SeasonGrid = {};

  for (const proTeamId of allEspnProTeamIds()) {
    const abbr = espnProTeamIdToSleeperAbbr(proTeamId);
    if (!abbr) continue;
    const opponents = schedules.opponentByProTeamId.get(proTeamId);
    const weekCells: Record<number, SeasonGridCell> = {};
    const myRating = (srsRatings.get(abbr) ?? 0) - (qb1OutTeams.has(abbr) ? QB1_SEASON_ENDING_DISCOUNT : 0);

    for (const week of WEEKS) {
      const weekly = opponents?.get(week);
      if (!weekly) {
        weekCells[week] = { opponent: null, isHome: false, winProbability: null, source: "bye" };
        continue;
      }
      const opponentAbbr = espnProTeamIdToSleeperAbbr(weekly.opponentProTeamId);
      if (!opponentAbbr) continue;

      const myMoneyline = moneylineByTeamWeek.get(`${abbr}|${week}`);
      const oppMoneyline = moneylineByTeamWeek.get(`${opponentAbbr}|${week}`);
      if (myMoneyline !== undefined && oppMoneyline !== undefined && myMoneyline > 0 && oppMoneyline > 0) {
        // Same vig-removal normalization as computeWeeklyAnalysis.ts's
        // own market-odds handling.
        const myRaw = 1 / myMoneyline;
        const oppRaw = 1 / oppMoneyline;
        weekCells[week] = { opponent: opponentAbbr, isHome: weekly.isHome, winProbability: myRaw / (myRaw + oppRaw), source: "market" };
        continue;
      }

      const oppRating = (srsRatings.get(opponentAbbr) ?? 0) - (qb1OutTeams.has(opponentAbbr) ? QB1_SEASON_ENDING_DISCOUNT : 0);
      const winProbability = winProbabilityFromRatings(myRating, oppRating, weekly.isHome);
      weekCells[week] = { opponent: opponentAbbr, isHome: weekly.isHome, winProbability, source: "model" };
    }
    grid[abbr] = weekCells;
  }

  const strategy = await generateSeasonStrategy({ season, currentWeek: nflState.week, entryLabel, usedTeams, grid });

  const { error } = await admin.from("survivor_season_grid").upsert(
    {
      season,
      grid,
      strategy_narrative: strategy.narrative,
      model: strategy.model,
      generated_at: new Date().toISOString(),
    },
    { onConflict: "season" }
  );
  if (error) throw new Error(`Couldn't save season grid: ${error.message}`);

  return { season, grid, strategyNarrative: strategy.narrative, model: strategy.model };
}

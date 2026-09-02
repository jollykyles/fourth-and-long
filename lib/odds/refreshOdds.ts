import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";
import { fetchNflOdds } from "@/lib/odds/theOddsApi";
import { oddsApiTeamNameToAbbr } from "@/lib/odds/teamNames";

export interface RefreshOddsResult {
  season: string;
  week: number;
  gamesFetched: number;
  teamsUpserted: number;
  unmatchedTeamNames: string[];
}

// One team_week_odds row per team per game — a Bills @ Texans game
// produces both a BUF row (spread relative to BUF, opponent HOU, is_home
// false) and a HOU row (spread relative to HOU, opponent BUF, is_home
// true). All games The Odds API currently returns get stamped with
// whatever NFL week getNflState() says is current — same "current week"
// treated as one global value that lib/signals/refresh.ts and
// lib/recommendations/generate.ts already use, not computed per-game
// from commence_time.
//
// The Odds API's /odds endpoint isn't scoped to "this week" — a real
// response can include next week's games too, once DraftKings has early
// lines up (confirmed live: caused a duplicate (season, season_type,
// week, nfl_team) key when a team's next-week game showed up alongside
// its current-week one, since both got stamped with the same
// nflState.week). Deduped below by keeping each team's single soonest
// (by commence_time) game — that's always the actual current-week matchup.
export async function refreshOdds(apiKey: string, includeMoneyline = false): Promise<RefreshOddsResult> {
  const admin = createAdminClient();
  const nflState = await getNflState();
  const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];

  const games = await fetchNflOdds(apiKey, includeMoneyline);
  const unmatchedTeamNames: string[] = [];

  interface TeamEntry {
    opponent: string;
    is_home: boolean;
    spread: number | null;
    total: number | null;
    moneyline: number | null;
    commenceTime: string;
  }
  const byTeam = new Map<string, TeamEntry>();

  const considerEntry = (team: string, entry: TeamEntry) => {
    const existing = byTeam.get(team);
    if (!existing || entry.commenceTime < existing.commenceTime) {
      byTeam.set(team, entry);
    }
  };

  for (const game of games) {
    const homeAbbr = oddsApiTeamNameToAbbr(game.homeTeam);
    const awayAbbr = oddsApiTeamNameToAbbr(game.awayTeam);
    if (!homeAbbr) unmatchedTeamNames.push(game.homeTeam);
    if (!awayAbbr) unmatchedTeamNames.push(game.awayTeam);
    if (!homeAbbr || !awayAbbr) continue;

    considerEntry(homeAbbr, {
      opponent: awayAbbr,
      is_home: true,
      spread: game.homeSpread,
      total: game.total,
      moneyline: game.homeMoneyline,
      commenceTime: game.commenceTime,
    });
    considerEntry(awayAbbr, {
      opponent: homeAbbr,
      is_home: false,
      spread: game.awaySpread,
      total: game.total,
      moneyline: game.awayMoneyline,
      commenceTime: game.commenceTime,
    });
  }

  // includeMoneyline is only ever true for the survivor feature's own
  // on-demand refresh, running well after the fantasy pipeline's own
  // spreads/totals-only upsert for the same week — upsert (not insert)
  // means this naturally layers moneyline onto rows that already exist,
  // and moneyline stays null on rows only ever written by the plain
  // fantasy path, never overwriting a real spread/total with a blank one.
  const rows = Array.from(byTeam.entries()).map(([nfl_team, entry]) => ({
    season: nflState.season,
    season_type: seasonType,
    week: nflState.week,
    nfl_team,
    opponent: entry.opponent,
    is_home: entry.is_home,
    spread: entry.spread,
    total: entry.total,
    ...(includeMoneyline ? { moneyline: entry.moneyline } : {}),
  }));

  if (rows.length > 0) {
    const { error } = await admin
      .from("team_week_odds")
      .upsert(rows, { onConflict: "season,season_type,week,nfl_team" });
    if (error) throw new Error(`Failed to upsert team_week_odds: ${error.message}`);
  }

  return {
    season: nflState.season,
    week: nflState.week,
    gamesFetched: games.length,
    teamsUpserted: rows.length,
    unmatchedTeamNames,
  };
}

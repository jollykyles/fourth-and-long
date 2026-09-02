import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";
import { refreshOdds } from "@/lib/odds/refreshOdds";
import { getAllTeamRecordStats, type TeamRecordStats } from "@/lib/espn/teamStats";
import { allEspnProTeamIds, espnProTeamIdToSleeperAbbr } from "@/lib/espn/proTeams";
import { getEspnProTeamSchedules } from "@/lib/espn/proTeamSchedules";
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

// Real bug caught via live output before shipping: ESPN's own
// `differential` stat field (lib/espn/teamStats.ts) is the SEASON TOTAL
// point differential, not a per-game figure — confirmed by cross-checking
// a real response (Seattle: avgPointsFor 10.67, avgPointsAgainst 15.0,
// gamesPlayed 3, differential -13.0 = exactly 3 * (10.67-15.0), not the
// per-game -4.33 the model needs). Using the raw field produced wildly
// overconfident probabilities (0.04% / 99.9% for a real week 5 matchup) —
// fixed by computing per-game differential directly from the two
// already-per-game fields instead of trusting the field name.
function modelWinProbability(myStats: TeamRecordStats | undefined, oppStats: TeamRecordStats | undefined, isHome: boolean): number | null {
  if (!myStats || !oppStats || myStats.avgPointsFor === null || myStats.avgPointsAgainst === null) return null;
  if (oppStats.avgPointsFor === null || oppStats.avgPointsAgainst === null) return null;
  const myPerGame = myStats.avgPointsFor - myStats.avgPointsAgainst;
  const oppPerGame = oppStats.avgPointsFor - oppStats.avgPointsAgainst;
  const marginEdge = myPerGame - oppPerGame + (isHome ? HOME_FIELD_POINTS : -HOME_FIELD_POINTS);
  const raw = 1 / (1 + Math.exp(-LOGISTIC_SCALE * marginEdge));
  // No NFL matchup is realistically ever this lopsided given real
  // single-game variance — a sanity clamp so early-season noise (a team
  // with 1-2 games played) can't produce a falsely absolute-looking
  // number even when the raw formula would technically allow it.
  return Math.min(0.95, Math.max(0.05, raw));
}

// Real, full end-to-end pipeline for the season-long strategy view: the
// real 18-week schedule (lib/espn/proTeamSchedules.ts, already built and
// confirmed live to cover the whole season, not just the current week),
// real team strength (lib/espn/teamStats.ts), real market odds where
// they exist yet (an on-demand moneyline refresh, same low-cadence
// reasoning as lib/survivor/computeWeeklyAnalysis.ts's own), and a model
// projection everywhere else. One Claude call synthesizes the whole grid
// into an actual sequencing recommendation — not 32*18 individual calls.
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

  const [schedules, teamStats, { data: allOddsRows }] = await Promise.all([
    getEspnProTeamSchedules(seasonYear),
    getAllTeamRecordStats(allEspnProTeamIds()),
    admin.from("team_week_odds").select("nfl_team, week, moneyline").eq("season", season).eq("season_type", seasonType).not("moneyline", "is", null),
  ]);

  // (team, week) -> raw decimal moneyline, for whatever weeks The Odds
  // API has actually priced right now (current week, occasionally next).
  const moneylineByTeamWeek = new Map<string, number>();
  for (const row of allOddsRows ?? []) {
    moneylineByTeamWeek.set(`${row.nfl_team}|${row.week}`, row.moneyline);
  }

  const statsByTeam = teamStats;
  const grid: SeasonGrid = {};

  for (const proTeamId of allEspnProTeamIds()) {
    const abbr = espnProTeamIdToSleeperAbbr(proTeamId);
    if (!abbr) continue;
    const opponents = schedules.opponentByProTeamId.get(proTeamId);
    const weekCells: Record<number, SeasonGridCell> = {};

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

      const myStats: TeamRecordStats | undefined = statsByTeam.get(abbr);
      const oppStats: TeamRecordStats | undefined = statsByTeam.get(opponentAbbr);
      const winProbability = modelWinProbability(myStats, oppStats, weekly.isHome);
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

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

// Real gap found and fixed after a direct user question: raw ESPN status
// strings ("Injured Reserve"/"Suspension") don't cover every real
// long-term-out mechanism — confirmed live via a real, current case (Josh
// Jacobs, Green Bay's real RB1, on the Commissioner's Exempt List after
// being charged with two misdemeanors) that ESPN's structured feed simply
// reports as "Out", identical to a routine one-week absence, with the real
// story only in the free-text injury note. Rather than re-deriving that
// judgment with more string-matching, this reuses the fantasy pipeline's
// own already-computed verdict (lib/recommendations/generate.ts) — Claude
// already read that exact free text and correctly assigned "cannot-play"
// ("Jacobs was placed on the Commissioner's Exempt List... cannot practice
// or play... categorically unavailable"), so this just asks whether that
// same judgment already exists for this week's starting QB/RB1, instead of
// trusting a narrower signal a second, less reliable way.
//
// Scoped to QB and RB specifically (team_depth_charts only tracks
// QB/RB/TE — see that table's own comment on why WR is excluded) — QB and
// true bell-cow RBs are the two positions where losing the starter has a
// real, defensible team-strength impact; WR/TE value is far more system-
// and target-distribution-dependent, too uncertain to assign one
// confident constant to.
//
// Deliberately checks EVERY depth-chart rank for the position, not just
// rank 1 — real bug caught live: ESPN's own depth chart is self-correcting,
// so a player who's actually out gets DEMOTED, not removed (confirmed
// live: Josh Jacobs, Green Bay's real RB1 before his Commissioner's
// Exempt List placement, is now listed at RB depth_rank 4, with MarShawn
// Lloyd promoted to RB1 — MarShawn Lloyd himself is obviously not "out").
// Checking only rank 1 would therefore NEVER catch the exact case this
// discount exists for. The "cannot-play" verdict itself (see below) is
// already the real significance filter — a truly irrelevant deep-bench
// player is very unlikely to have one, since generateWeeklyRecommendations
// only runs on fantasy-relevant players to begin with — so relaxing the
// rank filter doesn't meaningfully risk false positives.
const CANNOT_PLAY_DISCOUNT_POINTS: Record<"QB" | "RB", number> = { QB: 6, RB: 3 };

// Real bug caught live before shipping: a first version of this applied
// the discount to ALL 18 remaining weeks unconditionally. A live check of
// the real "Injured Reserve" population (205 real current entries) showed
// most explicitly aren't season-ending — many say things like "will miss
// at least the first four games" (a normal IR stint, not a career-ending
// one), so blanket-discounting the whole rest of the season badly
// overcorrected for the common case. This app has no reliable way to
// extract an exact return week from free-text injury notes, so rather
// than guess, it uses the one real, structural NFL rule that's always
// true: a player placed on IR must stay there a minimum of 4 games. A
// 4-week window is an honest floor — it will genuinely UNDER-count a
// longer absence (the real motivating case, Josh Jacobs, has no fixed
// return date at all, tied to an ongoing legal matter), but under-
// counting is the safer direction to be wrong in than assuming a full
// season for a player who's actually back in week 5.
const CANNOT_PLAY_DISCOUNT_WEEKS = 4;

async function getKeyPlayerCannotPlayDiscounts(
  admin: ReturnType<typeof createAdminClient>,
  season: string,
  currentWeek: number
): Promise<Map<string, Map<number, number>>> {
  const [{ data: depthChartRows }, injuries] = await Promise.all([
    admin.from("team_depth_charts").select("nfl_team, position, espn_player_id").in("position", ["QB", "RB"]),
    getLeagueInjuries().catch(() => []),
  ]);
  const rows = (depthChartRows ?? []) as Array<{ nfl_team: string; position: "QB" | "RB"; espn_player_id: number }>;
  if (rows.length === 0) return new Map();

  const espnIds = rows.map((r) => r.espn_player_id);
  const { data: playerRows } = await admin.from("players").select("sleeper_player_id, espn_player_id").in("espn_player_id", espnIds);
  const sleeperIdByEspnId = new Map((playerRows ?? []).map((p) => [p.espn_player_id, p.sleeper_player_id]));

  const sleeperIds = rows.map((r) => sleeperIdByEspnId.get(r.espn_player_id)).filter((id): id is string => !!id);
  const { data: recRows } = sleeperIds.length
    ? await admin
        .from("recommendations")
        .select("sleeper_player_id, verdict")
        .eq("season", season)
        .eq("week", currentWeek)
        .eq("season_type", "REG")
        .in("sleeper_player_id", sleeperIds)
        .eq("verdict", "cannot-play")
    : { data: [] };
  const cannotPlaySleeperIds = new Set((recRows ?? []).map((r) => r.sleeper_player_id));

  // Redundant, deliberately kept as a fallback: a player who hasn't yet
  // triggered a close-call recommendation row this week (e.g. the news
  // broke after the last generation pass) but already has an
  // unambiguous raw status still counts.
  const rawLongTermOutEspnIds = new Set(
    injuries.filter((i) => i.status === "Injured Reserve" || i.status === "Suspension").map((i) => i.espnPlayerId)
  );

  // One discount per (team, position) — even if a team somehow has two
  // real cannot-play RBs at once, that's still "lost our best RB" for
  // this model's purposes, not double the penalty.
  const pointsByTeamPosition = new Map<string, number>();
  for (const row of rows) {
    const sleeperId = sleeperIdByEspnId.get(row.espn_player_id);
    const outByVerdict = sleeperId ? cannotPlaySleeperIds.has(sleeperId) : false;
    const outByRawStatus = rawLongTermOutEspnIds.has(row.espn_player_id);
    if (!outByVerdict && !outByRawStatus) continue;
    pointsByTeamPosition.set(`${row.nfl_team}|${row.position}`, CANNOT_PLAY_DISCOUNT_POINTS[row.position]);
  }

  // team -> week -> discount, only for the bounded window described above.
  const discountByTeamWeek = new Map<string, Map<number, number>>();
  for (const [key, points] of pointsByTeamPosition) {
    const team = key.split("|")[0];
    const weekMap = discountByTeamWeek.get(team) ?? new Map<number, number>();
    for (let w = currentWeek; w < currentWeek + CANNOT_PLAY_DISCOUNT_WEEKS; w++) {
      weekMap.set(w, (weekMap.get(w) ?? 0) + points);
    }
    discountByTeamWeek.set(team, weekMap);
  }
  return discountByTeamWeek;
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

  const [schedules, gameResultsByTeam, cannotPlayDiscounts, { data: allOddsRows }] = await Promise.all([
    getEspnProTeamSchedules(seasonYear),
    getAllTeamGameResults(allEspnProTeamIds()),
    getKeyPlayerCannotPlayDiscounts(admin, season, nflState.week),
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

      // Discount is per-week now (a bounded window, not the whole
      // season) — see getKeyPlayerCannotPlayDiscounts's own comment.
      const myRating = (srsRatings.get(abbr) ?? 0) - (cannotPlayDiscounts.get(abbr)?.get(week) ?? 0);
      const oppRating = (srsRatings.get(opponentAbbr) ?? 0) - (cannotPlayDiscounts.get(opponentAbbr)?.get(week) ?? 0);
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

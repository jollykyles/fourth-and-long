import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { getEspnTeamRosterDetailed, IR_SLOT_ID, type EspnAuth, type EspnTeamRosterDetailed } from "@/lib/espn/client";
import { syncLeagueSettingsIfStale } from "@/lib/espn/syncLeagueSettings";
import { getEspnFreeAgents } from "@/lib/espn/freeAgents";
import { getEspnLineupRecommendation, type EspnLineupRecommendation } from "@/lib/espn/recommendations";
import { getEspnProTeamSchedules } from "@/lib/espn/proTeamSchedules";
import { getEspnPositionAgainstOpponent } from "@/lib/espn/positionAgainstOpponent";
import { resolveOnBye, buildPlayerMatchup, type PlayerMatchup } from "@/lib/espn/matchupContext";
import { buildNameTeamIndex, lookupByNameTeam } from "@/lib/players/nameMatch";
import { fetchPlayersByTeams } from "@/lib/players/fetchPlayersByTeams";
import { computeLineupDecisions, type DecisionRosterPlayer, type LineupDecision, type LineupHold } from "@/lib/autopilot/lineupDecisions";
import { computeWaiverDecisions, type FreeAgentCandidate, type WaiverDecision, type DepthChartPlayer } from "@/lib/autopilot/waiverDecisions";
import { fetchAllPages } from "@/lib/supabase/fetchAllPages";

// Same-position-only, mirrors SINGLE_POSITION_LINEUP_SLOTS in lib/espn/
// client.ts and FREE_AGENT_POSITIONS in the dashboard — FLEX (23)
// deliberately excluded, same reasoning as lineupDecisions.ts: no
// cross-position legality decoded here.
const WAIVER_CHECK_POSITIONS: Array<{ slotId: number; label: string }> = [
  { slotId: 0, label: "QB" },
  { slotId: 2, label: "RB" },
  { slotId: 4, label: "WR" },
  { slotId: 6, label: "TE" },
  { slotId: 16, label: "D/ST" },
  { slotId: 17, label: "K" },
];

export interface EspnRecommendationItem {
  espnPlayerId: number;
  name: string;
  fromLineupSlotId: number;
  toLineupSlotId: number;
}

export interface NamedEspnRecommendation {
  currentProjectedPoints: number;
  newProjectedPoints: number;
  currentWinPct: number;
  newWinPct: number;
  items: EspnRecommendationItem[];
}

export interface TeamDecisions {
  detailed: EspnTeamRosterDetailed;
  lineupDecisions: LineupDecision[];
  // Every current starter Auto-Pilot deliberately left alone this pass,
  // with why — "why is McCaffrey still in at RB1" made visible instead of
  // indistinguishable from "nothing ran." Purely informational, no
  // execution path; see lineupDecisions.ts's own comment on why this is a
  // separate type from LineupDecision rather than folded into it.
  lineupHolds: LineupHold[];
  waiverDecisions: WaiverDecision[];
  // ESPN's own lineup-optimization opinion — see
  // lib/espn/recommendations.ts's own comment. Informational only right
  // now: not blended into lineupDecisions and never auto-executed by the
  // cron, a deliberate choice pending a real decision on how much to
  // trust a second, independent decision source for unattended execution.
  espnRecommendation: NamedEspnRecommendation | null;
  // Also informational only, deliberately not folded into
  // lineupDecisions' swap trigger — ESPN's own weekly projectedPoints
  // (already the primary decision signal) is itself matchup-aware, so
  // stacking this on top would double-count opponent strength rather than
  // add a genuinely new signal. Real value here is explaining WHY a
  // projection looks the way it does to a human reading the suggestion.
  matchups: Array<PlayerMatchup & { onBye: boolean }>;
}

// The one place "what should this team's lineup/waivers look like right
// now" gets computed — shared by app/api/cron/autopilot-run/route.ts
// (which executes what it returns, for entitled leagues) and
// app/api/leagues/[id]/suggestions/route.ts (which only ever displays it,
// free for every connected ESPN league, execution locked separately).
// Read-only: fetches from ESPN and this project's own tables, writes
// nothing except the same settings-cache sync every roster read already
// does — never touches a roster or submits a transaction itself.
export async function computeTeamDecisions(params: {
  admin: ReturnType<typeof createAdminClient>;
  leagueRowId: string;
  settingsSyncedAt: string | null;
  existingTeamName: string | null;
  espnLeagueId: string;
  seasonYear: number;
  espnTeamId: number;
  auth: EspnAuth;
  // Default true (every existing caller's behavior, unchanged). False for
  // app/api/cron/autopilot-lineup-recheck/route.ts's hourly-on-game-days
  // safety pass — that pass exists purely to catch a late-breaking
  // OUT/inactive before kickoff, which is a lineup concern only; waivers
  // aren't time-sensitive the same way, so skipping them here avoids
  // hitting ESPN's free-agent endpoints (WAIVER_CHECK_POSITIONS's own
  // per-position fetch loop) every single hour for no real benefit.
  computeWaivers?: boolean;
  // Threaded straight through to lib/autopilot/lineupDecisions.ts's own
  // computeLineupDecisions — see that function's param comment. Default
  // false (unchanged behavior) for every existing caller.
  urgentLineupOnly?: boolean;
}): Promise<TeamDecisions> {
  const {
    admin,
    leagueRowId,
    settingsSyncedAt,
    existingTeamName,
    espnLeagueId,
    seasonYear,
    espnTeamId,
    auth,
    computeWaivers = true,
    urgentLineupOnly = false,
  } = params;

  const detailed = await getEspnTeamRosterDetailed(espnLeagueId, seasonYear, espnTeamId, auth);
  await syncLeagueSettingsIfStale(
    admin,
    leagueRowId,
    settingsSyncedAt,
    existingTeamName,
    detailed.settings,
    detailed.teamName,
    detailed.teamLogoUrl
  );

  // Both public/unauthenticated and independent of this team's roster —
  // fetched in parallel rather than after. A failure in either must never
  // take down the whole computation (this is informational/best-effort
  // enrichment, not core decision data), so each falls back to an empty
  // result rather than throwing.
  const [schedules, positionAgainstOpponent] = await Promise.all([
    getEspnProTeamSchedules(seasonYear).catch(() => null),
    getEspnPositionAgainstOpponent(espnLeagueId, seasonYear, auth).catch(() => null),
  ]);

  const seasonStr = String(seasonYear);

  // Match each ESPN roster player to our global sleeper_player_id by
  // name+team — mirrors app/api/leagues/[id]/roster/route.ts exactly,
  // including the D/ST special-case (ESPN's "Patriots D/ST" vs Sleeper's
  // "New England Patriots" can't be name-matched, but Sleeper's defense
  // player_id is just the team abbreviation).
  // Filtering by team, not literal full_name — an exact-name prefilter
  // silently drops any player whose ESPN fullName carries a suffix our
  // cache doesn't ("Kenneth Walker III" vs "Kenneth Walker"), confirmed
  // via a real repro. normalizeName (inside lookupByNameTeam) already
  // strips those, but only for candidates that actually got fetched — see
  // fetchPlayersByTeams's own comment on the pagination bug that used to
  // drop candidates a different way entirely.
  const teams = [...new Set(detailed.players.map((p) => p.team).filter((t): t is string => !!t))];
  const candidates = await fetchPlayersByTeams(admin, teams);
  const nameTeamIndex = buildNameTeamIndex(
    Object.fromEntries(candidates.map((c) => [c.sleeper_player_id, { full_name: c.full_name, team: c.nfl_team }]))
  );
  // Computed once per player and reused for both roster (feeds the decision
  // engines) and matchups (feeds the free suggestions API/UI) — the two
  // must never disagree on whether a given player is on bye.
  const onByeByEspnPlayerId = new Map(
    detailed.players.map((p) => [p.espnPlayerId, resolveOnBye(p.proTeamId, detailed.scoringPeriodId, schedules, p.onBye)])
  );

  const roster: DecisionRosterPlayer[] = detailed.players.map((p) => ({
    espnPlayerId: p.espnPlayerId,
    sleeperPlayerId: p.position === "D/ST" ? (p.team ?? null) : p.team ? lookupByNameTeam(nameTeamIndex, p.name, p.team) : null,
    name: p.name,
    position: p.position,
    team: p.team,
    lineupSlotId: p.lineupSlotId,
    isStarter: p.isStarter,
    injuryStatus: p.injuryStatus,
    projectedPoints: p.projectedPoints,
    droppable: p.droppable,
    onBye: onByeByEspnPlayerId.get(p.espnPlayerId) ?? p.onBye,
    gameLocked: p.gameLocked,
  }));

  const matchups: TeamDecisions["matchups"] = detailed.players.map((p) => ({
    ...buildPlayerMatchup(p, detailed.scoringPeriodId, schedules, positionAgainstOpponent),
    onBye: onByeByEspnPlayerId.get(p.espnPlayerId) ?? p.onBye,
  }));

  const [recommendationRows, draftBoardRows] = await Promise.all([
    // Ordered ascending so the Map built below (last-write-wins on
    // duplicate keys) naturally resolves to the MOST RECENT recommendation
    // per player — previously unspecified/accidental, since multiple rows
    // can exist per player/week as signal_hash (and now news_fingerprint)
    // change over a season. Not a theoretical bug: news makes signal_hash
    // change much more often than it used to.
    //
    // Paginated via fetchAllPages, not a plain .select() — confirmed live,
    // 2026-09-13: a single week's recommendations table can hold ~3000
    // rows (multiple regenerations per player as signals/news change),
    // well past PostgREST's silent 1000-row default cap. An unpaginated
    // ascending-ordered read truncates to the OLDEST 1000, which silently
    // resurrects a stale, superseded verdict for any player whose true
    // latest row falls in the dropped remainder — confirmed via a real
    // case where a "start" from three days ago lost to a "sit" from five
    // days ago purely because of where each landed in a truncated read.
    fetchAllPages<{ sleeper_player_id: string; verdict: string | null }>((offset) =>
      admin
        .from("recommendations")
        .select("sleeper_player_id, verdict")
        .eq("season", seasonStr)
        .eq("week", detailed.scoringPeriodId)
        .order("generated_at", { ascending: true })
        .range(offset, offset + 999)
    ),
    fetchAllPages<{ sleeper_player_id: string; position: string; rank: number }>((offset) =>
      admin
        .from("draft_board_entries")
        .select("sleeper_player_id, position, rank")
        .eq("season", seasonStr)
        .range(offset, offset + 999)
    ),
  ]);
  const recommendations = recommendationRows.map((r) => ({
    sleeperPlayerId: r.sleeper_player_id,
    verdict: r.verdict as "start" | "sit" | "flex-toss-up" | "cannot-play" | null,
  }));
  const draftBoard = draftBoardRows.map((r) => ({ sleeperPlayerId: r.sleeper_player_id, position: r.position, rank: r.rank }));

  // A standing, user-set "never touch this player" list — see
  // supabase/migrations/0027_autopilot_protected_players.sql.
  const { data: protectedRows } = await admin
    .from("autopilot_protected_players")
    .select("sleeper_player_id")
    .eq("league_id", leagueRowId);
  const protectedSleeperIds = new Set((protectedRows ?? []).map((r) => r.sleeper_player_id));

  const irSlotCount = detailed.settings.lineupSlotCounts[String(IR_SLOT_ID)] ?? 0;
  const { decisions: lineupDecisions, holds: lineupHolds } = computeLineupDecisions(
    roster,
    detailed.emptyStarterSlots,
    recommendations,
    draftBoard,
    irSlotCount,
    protectedSleeperIds,
    urgentLineupOnly
  );

  let waiverDecisions: WaiverDecision[] = [];
  if (computeWaivers) {
    const freeAgentsByPosition = new Map<string, FreeAgentCandidate[]>();
    const freeAgentTeams: string[] = [];
    const rawFreeAgentsByPosition = new Map<string, Awaited<ReturnType<typeof getEspnFreeAgents>>>();
    for (const { slotId, label } of WAIVER_CHECK_POSITIONS) {
      const freeAgents = await getEspnFreeAgents(espnLeagueId, seasonYear, detailed.scoringPeriodId, slotId, auth);
      rawFreeAgentsByPosition.set(label, freeAgents);
      freeAgentTeams.push(...freeAgents.map((fa) => fa.team).filter((t): t is string => !!t));
    }
    // Same team-filter fix as the roster match above — see its comment.
    const freeAgentCandidates = await fetchPlayersByTeams(admin, [...new Set(freeAgentTeams)]);
    const freeAgentNameTeamIndex = buildNameTeamIndex(
      Object.fromEntries(freeAgentCandidates.map((c) => [c.sleeper_player_id, { full_name: c.full_name, team: c.nfl_team }]))
    );
    for (const [label, freeAgents] of rawFreeAgentsByPosition) {
      freeAgentsByPosition.set(
        label,
        freeAgents.map((fa) => ({
          espnPlayerId: fa.espnPlayerId,
          sleeperPlayerId: fa.position === "D/ST" ? (fa.team ?? null) : fa.team ? lookupByNameTeam(freeAgentNameTeamIndex, fa.name, fa.team) : null,
          name: fa.name,
          position: fa.position,
          status: fa.status,
          percentOwned: fa.percentOwned,
          injuryStatus: fa.injuryStatus,
        }))
      );
    }

    // Only QB/RB/TE (see lib/espn/depthCharts.ts), scoped to this roster's
    // own teams — the only ones a handcuff check could ever need. Keyed
    // "team|position" to match findHandcuffMatch's lookup exactly.
    const { data: depthChartRows } = teams.length
      ? await admin.from("team_depth_charts").select("nfl_team, position, espn_player_id, depth_rank").in("nfl_team", teams)
      : { data: [] };
    const depthChartsByTeamPosition = new Map<string, DepthChartPlayer[]>();
    for (const row of depthChartRows ?? []) {
      const key = `${row.nfl_team}|${row.position}`;
      const existing = depthChartsByTeamPosition.get(key) ?? [];
      existing.push({ espnPlayerId: row.espn_player_id, depthRank: row.depth_rank });
      depthChartsByTeamPosition.set(key, existing);
    }

    waiverDecisions = computeWaiverDecisions(
      roster.filter((p) => !p.isStarter),
      freeAgentsByPosition,
      recommendations,
      draftBoard,
      roster.filter((p) => p.isStarter),
      depthChartsByTeamPosition,
      protectedSleeperIds
    );
  }

  // Best-effort, same discipline as schedules/positionAgainstOpponent above
  // — genuinely informational only (see TeamDecisions' own doc comment), so
  // a failure here must never take down lineupDecisions/lineupHolds/
  // waiverDecisions, which have nothing to do with ESPN's own
  // recommendation engine. Confirmed via a real 500 hitting this route
  // live: ESPN returned 409 for a real league/team combination — the
  // existing code had no defensive wrapping here despite the sibling
  // fetches two lines up already establishing this exact pattern.
  const rawRecommendation = await getEspnLineupRecommendation(espnLeagueId, seasonYear, espnTeamId, auth).catch(() => null);
  const playerNameById = new Map(detailed.players.map((p) => [p.espnPlayerId, p.name]));
  const espnRecommendation: NamedEspnRecommendation | null = rawRecommendation
    ? {
        currentProjectedPoints: rawRecommendation.currentProjectedPoints,
        newProjectedPoints: rawRecommendation.newProjectedPoints,
        currentWinPct: rawRecommendation.currentWinPct,
        newWinPct: rawRecommendation.newWinPct,
        items: rawRecommendation.items.map((item) => ({
          espnPlayerId: item.playerId,
          name: playerNameById.get(item.playerId) ?? `Player #${item.playerId}`,
          fromLineupSlotId: item.fromLineupSlotId,
          toLineupSlotId: item.toLineupSlotId,
        })),
      }
    : null;

  return { detailed, lineupDecisions, lineupHolds, waiverDecisions, espnRecommendation, matchups };
}

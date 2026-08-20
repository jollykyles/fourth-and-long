// Pure decision logic — no DB/ESPN calls in here, so it's testable with
// plain data in, decisions out. Reuses the same same-position bench-
// comparison shape as extension/components/sidebar/SyncedRosterPlan.tsx's
// findSuggestion, but gated by a stricter, explainable trigger since
// nothing here has a human confirming it before it fires: a suggestion a
// person can shrug off is fine to base on "any better-ranked bench player
// exists"; a swap that just happens on its own needs a real reason.

// ESPN's own confirmed injuryStatus values (see lib/espn/client.ts) —
// these two specifically mean "not playing this week."
const OUT_INJURY_STATUSES = new Set(["OUT", "INJURY_RESERVE"]);

export interface DecisionRosterPlayer {
  espnPlayerId: number;
  sleeperPlayerId: string | null;
  name: string;
  position: string | null;
  lineupSlotId: number;
  isStarter: boolean;
  injuryStatus: string | null;
}

export interface DecisionEmptySlot {
  lineupSlotId: number;
  position: string;
}

export interface WeeklyRecommendation {
  sleeperPlayerId: string;
  verdict: "start" | "sit" | "flex-toss-up" | null;
}

export interface DraftBoardRank {
  sleeperPlayerId: string;
  position: string;
  rank: number;
}

export type LineupDecision =
  | {
      kind: "swap";
      starterEspnPlayerId: number;
      starterName: string;
      starterLineupSlotId: number;
      benchEspnPlayerId: number;
      benchName: string;
      benchLineupSlotId: number;
      reason: string;
    }
  | {
      kind: "fill";
      emptySlotLineupId: number;
      benchEspnPlayerId: number;
      benchName: string;
      benchLineupSlotId: number;
      reason: string;
    };

// Exported for lib/autopilot/waiverDecisions.ts — same draft-board-rank
// concept, no reason to rebuild this lookup a second way there.
export interface RankLookup {
  bySleeperId: Map<string, number>; // sleeper_player_id -> rank
  byPosition: Map<string, Array<{ sleeperPlayerId: string; rank: number }>>;
}

export function buildRankLookup(draftBoard: DraftBoardRank[]): RankLookup {
  const bySleeperId = new Map<string, number>();
  const byPosition = new Map<string, Array<{ sleeperPlayerId: string; rank: number }>>();
  for (const entry of draftBoard) {
    bySleeperId.set(entry.sleeperPlayerId, entry.rank);
    const list = byPosition.get(entry.position) ?? [];
    list.push({ sleeperPlayerId: entry.sleeperPlayerId, rank: entry.rank });
    byPosition.set(entry.position, list);
  }
  for (const list of byPosition.values()) list.sort((a, b) => a.rank - b.rank);
  return { bySleeperId, byPosition };
}

export function verdictFor(
  sleeperPlayerId: string | null,
  recommendations: Map<string, WeeklyRecommendation["verdict"]>
): WeeklyRecommendation["verdict"] {
  if (!sleeperPlayerId) return null;
  return recommendations.get(sleeperPlayerId) ?? null;
}

// Best bench player at `position`, excluding anyone with a "sit" verdict
// (never swap a bad starter for a recommendation that's itself bad) and
// anyone already claimed by an earlier decision in this same pass (one
// bench player can only cover one gap).
function bestBenchOption(
  position: string,
  bench: DecisionRosterPlayer[],
  claimedEspnPlayerIds: Set<number>,
  ranks: RankLookup,
  recommendations: Map<string, WeeklyRecommendation["verdict"]>
): { player: DecisionRosterPlayer; rank: number } | null {
  const candidates = bench
    .filter((b) => b.position === position && b.sleeperPlayerId && !claimedEspnPlayerIds.has(b.espnPlayerId))
    .filter((b) => verdictFor(b.sleeperPlayerId, recommendations) !== "sit")
    .map((b) => ({ player: b, rank: ranks.bySleeperId.get(b.sleeperPlayerId!) }))
    .filter((b): b is { player: DecisionRosterPlayer; rank: number } => b.rank !== undefined)
    .sort((a, b) => a.rank - b.rank);
  return candidates[0] ?? null;
}

export function computeLineupDecisions(
  roster: DecisionRosterPlayer[],
  emptySlots: DecisionEmptySlot[],
  recommendationsInput: WeeklyRecommendation[],
  draftBoardInput: DraftBoardRank[]
): LineupDecision[] {
  const recommendations = new Map(recommendationsInput.map((r) => [r.sleeperPlayerId, r.verdict]));
  const ranks = buildRankLookup(draftBoardInput);
  const bench = roster.filter((p) => !p.isStarter);
  const claimedEspnPlayerIds = new Set<number>();
  const decisions: LineupDecision[] = [];

  for (const starter of roster.filter((p) => p.isStarter)) {
    if (!starter.position) continue;
    const verdict = verdictFor(starter.sleeperPlayerId, recommendations);
    const isSitCandidate = verdict === "sit" || (starter.injuryStatus !== null && OUT_INJURY_STATUSES.has(starter.injuryStatus));
    if (!isSitCandidate) continue;

    const option = bestBenchOption(starter.position, bench, claimedEspnPlayerIds, ranks, recommendations);
    if (!option) continue;

    claimedEspnPlayerIds.add(option.player.espnPlayerId);
    decisions.push({
      kind: "swap",
      starterEspnPlayerId: starter.espnPlayerId,
      starterName: starter.name,
      starterLineupSlotId: starter.lineupSlotId,
      benchEspnPlayerId: option.player.espnPlayerId,
      benchName: option.player.name,
      benchLineupSlotId: option.player.lineupSlotId,
      reason:
        verdict === "sit"
          ? `Verdict "sit" this week, better-ranked bench option available (#${option.rank}).`
          : `Injury status ${starter.injuryStatus}, better-ranked bench option available (#${option.rank}).`,
    });
  }

  // A truly empty slot is a strictly one-sided improvement — no downside
  // to filling it with any ranked bench player at that position, no "sit"
  // trigger needed the way a swap needs one.
  for (const slot of emptySlots) {
    const option = bestBenchOption(slot.position, bench, claimedEspnPlayerIds, ranks, recommendations);
    if (!option) continue;

    claimedEspnPlayerIds.add(option.player.espnPlayerId);
    decisions.push({
      kind: "fill",
      emptySlotLineupId: slot.lineupSlotId,
      benchEspnPlayerId: option.player.espnPlayerId,
      benchName: option.player.name,
      benchLineupSlotId: option.player.lineupSlotId,
      reason: `Empty starter slot, ranked bench option available (#${option.rank}).`,
    });
  }

  return decisions;
}

// Pure decision logic, same shape as lineupDecisions.ts: data in, decisions
// out, no DB/ESPN calls in here. Free agents have to be fetched per
// position beforehand (lib/espn/freeAgents.ts's getEspnFreeAgents is
// position-scoped, not a single "browse everything" call) — the caller
// does that and passes the results in.
//
// Deliberately conservative in a different way than lineupDecisions.ts: a
// bad lineup swap costs nothing (swap it back next sweep); a bad waiver
// claim drops a real roster player and spends real waiver priority, which
// isn't undone by the next sweep. So this only ever proposes ONE claim per
// position per sweep (the single worst bench player there, if a genuinely
// better-ranked free agent exists), never drops anyone with a "start"
// verdict this week, and requires the free agent to be strictly better
// ranked than the drop candidate — no invented numeric margin beyond what
// the rest of this codebase already uses for "is this actually better."
import {
  buildRankLookup,
  verdictFor,
  type DecisionRosterPlayer,
  type DraftBoardRank,
  type WeeklyRecommendation,
} from "@/lib/autopilot/lineupDecisions";

export interface FreeAgentCandidate {
  espnPlayerId: number;
  sleeperPlayerId: string | null;
  name: string;
  position: string;
  // ESPN's own kona_player_info status ("FREEAGENT" or "WAIVERS" in every
  // capture seen so far) — determines which of lib/espn/write.ts's two
  // add transactions the caller needs to send, not interchangeable.
  status: string;
}

export interface WaiverDecision {
  addEspnPlayerId: number;
  addName: string;
  addStatus: string;
  dropEspnPlayerId: number;
  dropName: string;
  position: string;
  reason: string;
  // Carried through so a FAAB bid-sizing caller (lib/autopilot/faabBid.ts)
  // doesn't need to re-derive ranks from the draft board a second time —
  // dropRank null means the drop candidate wasn't ranked at all, i.e. the
  // largest possible improvement.
  addRank: number;
  dropRank: number | null;
}

export function computeWaiverDecisions(
  bench: DecisionRosterPlayer[],
  freeAgentsByPosition: Map<string, FreeAgentCandidate[]>,
  recommendationsInput: WeeklyRecommendation[],
  draftBoardInput: DraftBoardRank[]
): WaiverDecision[] {
  const recommendations = new Map(recommendationsInput.map((r) => [r.sleeperPlayerId, r.verdict]));
  const ranks = buildRankLookup(draftBoardInput);
  const decisions: WaiverDecision[] = [];

  for (const position of freeAgentsByPosition.keys()) {
    // droppable === false excludes ESPN's own "Undroppable" players (see
    // lib/espn/client.ts's EspnRosterEntryDetailed.droppable) — attempting
    // to drop one would just get rejected by ESPN outright, so they're
    // never even considered as a drop candidate in the first place.
    const positionBench = bench.filter((p) => p.position === position && p.sleeperPlayerId && p.droppable);
    if (positionBench.length === 0) continue;

    // The single worst-ranked bench player at this position — unranked
    // (not on the draft board at all) counts as worse than any ranked one.
    const withRank = positionBench
      .map((p) => ({ player: p, rank: ranks.bySleeperId.get(p.sleeperPlayerId!) ?? null }))
      .sort((a, b) => (b.rank ?? Infinity) - (a.rank ?? Infinity));
    const dropCandidate = withRank[0];
    if (verdictFor(dropCandidate.player.sleeperPlayerId, recommendations) === "start") continue;

    const bestFreeAgent = (freeAgentsByPosition.get(position) ?? [])
      .filter((fa) => fa.sleeperPlayerId)
      .map((fa) => ({ fa, rank: ranks.bySleeperId.get(fa.sleeperPlayerId!) }))
      .filter((x): x is { fa: FreeAgentCandidate; rank: number } => x.rank !== undefined)
      .sort((a, b) => a.rank - b.rank)[0];
    if (!bestFreeAgent) continue;
    if (dropCandidate.rank !== null && bestFreeAgent.rank >= dropCandidate.rank) continue;

    decisions.push({
      addEspnPlayerId: bestFreeAgent.fa.espnPlayerId,
      addName: bestFreeAgent.fa.name,
      addStatus: bestFreeAgent.fa.status,
      dropEspnPlayerId: dropCandidate.player.espnPlayerId,
      dropName: dropCandidate.player.name,
      position,
      addRank: bestFreeAgent.rank,
      dropRank: dropCandidate.rank,
      reason:
        dropCandidate.rank !== null
          ? `Free agent ranked #${bestFreeAgent.rank} beats worst-ranked ${position} on the bench (#${dropCandidate.rank}).`
          : `Free agent ranked #${bestFreeAgent.rank}; worst-ranked ${position} on the bench isn't ranked at all.`,
    });
  }

  return decisions;
}

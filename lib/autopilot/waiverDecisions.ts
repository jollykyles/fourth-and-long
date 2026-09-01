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
  // ESPN's own real-time "% of leagues rostering this player" — used only
  // as a fallback signal for free agents with no preseason draft-board
  // rank at all (see the trending-pickup branch below).
  percentOwned: number;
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
  // largest possible improvement. addRank null means the add itself has no
  // preseason draft-board rank either — possible via the trending-pickup
  // fallback (ownership%, not rank, is why it was picked) or the handcuff
  // override below (a real backup is often an unranked deep-bench player),
  // and only ever paired with a null dropRank for the trending case —
  // the handcuff override can pair with a ranked dropRank too.
  addRank: number | null;
  dropRank: number | null;
}

// A team's real depth-chart order at one position (lib/espn/depthCharts.ts
// — QB/RB/TE only, see that file's own comment on why WR is excluded).
// Kept as a minimal local shape rather than importing the ESPN client
// module's type, so this file's "pure logic, no DB/ESPN calls" claim
// stays literally true.
export interface DepthChartPlayer {
  espnPlayerId: number;
  depthRank: number;
}

// A free agent's real, current league-wide ownership% — used only as a
// fallback for a class of add this logic previously never considered at
// all: an in-season emergent role player who was never on the preseason
// draft board is invisible to the rank-based comparison below no matter
// how clearly the rest of the league has started grabbing them. Kept
// deliberately conservative so this can't outbid a real, drafted bench
// player on a speculative signal: only considered when NO free agent at
// this position has a draft-board rank, and the drop candidate is itself
// unranked too (nothing lost swapping the weakest, already-unranked bench
// spot for a real trending pickup).
const MIN_TRENDING_OWNERSHIP_PCT = 15;

// A "handcuff" — the real backup directly behind a roster starter, per
// that team's own depth chart — only overrides the normal rank-based pick
// when the starter's injury is serious enough that the backup has a real
// chance of meaningful volume this week. "Questionable" alone is too
// often a coin-flip (the starter frequently still plays) to justify
// spending a roster spot + FAAB on a specific handcuff over a genuinely
// better-ranked free agent; OUT/INJURY_RESERVE/DOUBTFUL is the real,
// serious tier worth overriding for. This mirrors real fantasy strategy —
// direct handcuffs are valuable specifically because they protect an
// existing investment with near-certain added opportunity, which a
// generically higher-ranked stranger on an unrelated team doesn't offer —
// while staying disciplined about when that's actually true.
const HANDCUFF_TRIGGER_STATUSES = new Set(["OUT", "INJURY_RESERVE", "DOUBTFUL"]);

interface HandcuffMatch {
  fa: FreeAgentCandidate;
  starterName: string;
  starterInjuryStatus: string;
}

// Only reached for a position lib/espn/depthCharts.ts actually tracks
// (QB/RB/TE — see that file's own comment on why WR isn't). Takes the
// FIRST injured starter with a real depth-chart-backed backup available
// as a free agent; a roster with two simultaneously hurt starters at the
// same position is rare enough that picking one deterministically (rather
// than trying to rank between them) is a reasonable simplification.
function findHandcuffMatch(
  position: string,
  starters: DecisionRosterPlayer[],
  freeAgents: FreeAgentCandidate[],
  depthChartsByTeamPosition: Map<string, DepthChartPlayer[]>
): HandcuffMatch | null {
  const injuredStarters = starters.filter(
    (s) => s.position === position && s.team && s.injuryStatus !== null && HANDCUFF_TRIGGER_STATUSES.has(s.injuryStatus)
  );

  for (const starter of injuredStarters) {
    const depthChart = depthChartsByTeamPosition.get(`${starter.team}|${position}`);
    if (!depthChart) continue;
    const starterEntry = depthChart.find((d) => d.espnPlayerId === starter.espnPlayerId);
    if (!starterEntry) continue;
    const backupEntry = depthChart.find((d) => d.depthRank === starterEntry.depthRank + 1);
    if (!backupEntry) continue;
    const fa = freeAgents.find((f) => f.espnPlayerId === backupEntry.espnPlayerId);
    if (!fa) continue;
    return { fa, starterName: starter.name, starterInjuryStatus: starter.injuryStatus as string };
  }
  return null;
}

export function computeWaiverDecisions(
  bench: DecisionRosterPlayer[],
  freeAgentsByPosition: Map<string, FreeAgentCandidate[]>,
  recommendationsInput: WeeklyRecommendation[],
  draftBoardInput: DraftBoardRank[],
  starters: DecisionRosterPlayer[] = [],
  depthChartsByTeamPosition: Map<string, DepthChartPlayer[]> = new Map(),
  // A standing, user-set "never touch this player" list
  // (autopilot_protected_players) — excluded from drop-candidate
  // consideration only. Deliberately NOT filtered out of `starters`: a
  // protected starter can still drive a real handcuff pickup (adding
  // their backup as a free agent never touches the protected player
  // themselves), so protection there would over-exclude for no reason.
  protectedSleeperIds: Set<string> = new Set()
): WaiverDecision[] {
  const recommendations = new Map(recommendationsInput.map((r) => [r.sleeperPlayerId, r.verdict]));
  const ranks = buildRankLookup(draftBoardInput);
  const decisions: WaiverDecision[] = [];

  for (const position of freeAgentsByPosition.keys()) {
    // droppable === false excludes ESPN's own "Undroppable" players (see
    // lib/espn/client.ts's EspnRosterEntryDetailed.droppable) — attempting
    // to drop one would just get rejected by ESPN outright, so they're
    // never even considered as a drop candidate in the first place. A
    // protected player is excluded the same way, same reasoning.
    const positionBench = bench.filter(
      (p) => p.position === position && p.sleeperPlayerId && p.droppable && !protectedSleeperIds.has(p.sleeperPlayerId)
    );
    if (positionBench.length === 0) continue;

    // The single worst-ranked bench player at this position — unranked
    // (not on the draft board at all) counts as worse than any ranked one.
    const withRank = positionBench
      .map((p) => ({ player: p, rank: ranks.bySleeperId.get(p.sleeperPlayerId!) ?? null }))
      .sort((a, b) => (b.rank ?? Infinity) - (a.rank ?? Infinity));
    const dropCandidate = withRank[0];
    if (verdictFor(dropCandidate.player.sleeperPlayerId, recommendations) === "start") continue;

    const rankedFreeAgent = (freeAgentsByPosition.get(position) ?? [])
      .filter((fa) => fa.sleeperPlayerId)
      .map((fa) => ({ fa, rank: ranks.bySleeperId.get(fa.sleeperPlayerId!) }))
      .filter((x): x is { fa: FreeAgentCandidate; rank: number } => x.rank !== undefined)
      .sort((a, b) => a.rank - b.rank)[0];

    let bestFreeAgent: { fa: FreeAgentCandidate; rank: number | null } | undefined = rankedFreeAgent;
    let reason: string | null = null;

    // Handcuff override — takes priority over the rank-based pick above
    // when it fires (see HANDCUFF_TRIGGER_STATUSES's comment for the real
    // strategy reasoning). Checked before the trending fallback below:
    // a real, depth-chart-confirmed handcuff to an actually-hurt starter
    // is a higher-confidence signal than a merely-trending ownership%.
    const handcuff = findHandcuffMatch(position, starters, freeAgentsByPosition.get(position) ?? [], depthChartsByTeamPosition);
    if (handcuff) {
      const handcuffRank = handcuff.fa.sleeperPlayerId ? (ranks.bySleeperId.get(handcuff.fa.sleeperPlayerId) ?? null) : null;
      bestFreeAgent = { fa: handcuff.fa, rank: handcuffRank };
      reason = `${handcuff.starterName} is ${handcuff.starterInjuryStatus.toLowerCase().replace("_", " ")} — this free agent is their direct backup on the real depth chart, a higher-confidence pickup than the generic best-ranked option at ${position}.`;
    }

    // Trending-pickup fallback: only reached when there's no handcuff
    // override and no ranked free agent at all, AND the drop candidate is
    // itself unranked — see MIN_TRENDING_OWNERSHIP_PCT's comment for why
    // this stays this narrow.
    if (!bestFreeAgent && dropCandidate.rank === null) {
      const trending = (freeAgentsByPosition.get(position) ?? [])
        .filter((fa) => fa.percentOwned >= MIN_TRENDING_OWNERSHIP_PCT)
        .sort((a, b) => b.percentOwned - a.percentOwned)[0];
      if (trending) {
        bestFreeAgent = { fa: trending, rank: null };
        reason = `Free agent has no preseason rank but is owned in ${Math.round(trending.percentOwned)}% of leagues — a real league-wide trend — and the worst-ranked ${position} on the bench isn't ranked at all either.`;
      }
    }

    if (!bestFreeAgent) continue;
    // A handcuff override deliberately bypasses this rank comparison — the
    // whole point (per HANDCUFF_TRIGGER_STATUSES's comment) is that it can
    // beat a better-ranked stranger, not just a worse one.
    if (!handcuff && dropCandidate.rank !== null && bestFreeAgent.rank !== null && bestFreeAgent.rank >= dropCandidate.rank) continue;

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
        reason ??
        (dropCandidate.rank !== null
          ? `Free agent ranked #${bestFreeAgent.rank} beats worst-ranked ${position} on the bench (#${dropCandidate.rank}).`
          : `Free agent ranked #${bestFreeAgent.rank}; worst-ranked ${position} on the bench isn't ranked at all.`),
    });
  }

  return decisions;
}

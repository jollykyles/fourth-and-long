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
  OUT_INJURY_STATUSES,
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
  // ESPN's own injuryStatus for this free agent (lib/espn/freeAgents.ts
  // already fetches it) — real gap found live, 2026-10-07: a free agent's
  // PRESEASON draft-board rank doesn't change just because they went on
  // season-ending IR mid-season, so without this a genuinely unplayable
  // player (confirmed: De'Von Achane, torn ACL, season-ending IR) could
  // still be "the best-ranked free agent" and get proposed as a real
  // waiver claim.
  injuryStatus: string | null;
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

// A free agent's real, current league-wide ownership% — still carried on
// FreeAgentCandidate and shown as informational context elsewhere (the
// dashboard/extension's free-agent browser), but NO LONGER used to
// auto-execute a waiver claim. It used to have a "trending-pickup
// fallback" here: propose the highest-owned unranked free agent whenever
// the worst-ranked bench player at a position was itself unranked. Real,
// live evidence removed it, 2026-09-03: the drop candidates it actually
// picked in production were Jared Goff and Luther Burden III — both real,
// legitimate rostered players, `rank === null` for both only because the
// draft board caps at the top 12-24 per position (confirmed live: exactly
// 12 QB rows total), not because they're obscure. "Unranked" turned out
// to mean "outside an arbitrary preseason cutoff," not "worthless," so
// gating an autonomous drop/add on it was never actually safe — a raw
// ownership trend also carries no judgment about whether the ADD is
// genuinely better than the specific player being cut, which is exactly
// how it proposed dropping Goff for Daniel Jones and Burden for Rashid
// Shaheed despite the user's own read being the opposite. Removed rather
// than re-tuned: there's no cheap fix that preserves "catch a genuine
// emergent player" while excluding every legitimately-ranked-but-outside-
// the-cap player like Goff.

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
    // A depth chart lists the next man up by role, not health — the
    // immediate backup can himself be hurt (two injuries at the same
    // position isn't rare). Same hard-fact bar every other free-agent
    // pick in this file now holds candidates to.
    if (fa.injuryStatus !== null && OUT_INJURY_STATUSES.has(fa.injuryStatus)) continue;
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

    // Real gap found live, 2026-10-09, same day as the fix below it: a
    // bye-week player's projectedPoints is null for a completely
    // different reason than "ESPN hasn't projected them" — there's no
    // game to project at all. That's a one-week scheduling fact, not
    // evidence of low value, so it must never feed into "who's the worst
    // bench player" the way an unprojected player's null otherwise does
    // just below. Prefer a non-bye candidate whenever one exists; only
    // fall back to considering a bye-week player if every bench option at
    // this position is on bye this week (nothing else to compare at all).
    const nonByeBench = positionBench.filter((p) => !p.onBye);
    const dropCandidatePool = nonByeBench.length > 0 ? nonByeBench : positionBench;

    // The single worst bench player at this position. Real gap found
    // live, 2026-10-09: this used to be rank-only, treating an unranked
    // bench player as automatically the worst one regardless of real,
    // current production — the exact "unranked isn't automatically
    // worthless" mistake already fixed elsewhere in this file (the
    // trending-pickup fallback), just reintroduced here in the opposite
    // direction. Now prefers this week's real ESPN projection when BOTH
    // candidates being compared have one, same philosophy
    // lib/autopilot/lineupDecisions.ts's bestBenchOption already uses for
    // exactly this reason — a week-specific, matchup-aware number beats a
    // static preseason rank for "how good is this player right now."
    // Falls back to rank (unranked still counts as worse than any ranked
    // one) whenever a real projection isn't available for both sides,
    // same honest-uncertainty handling used throughout this codebase
    // rather than treating a missing number as proof of anything.
    const withRank = dropCandidatePool
      .map((p) => ({ player: p, rank: ranks.bySleeperId.get(p.sleeperPlayerId!) ?? null, projectedPoints: p.projectedPoints }))
      .sort((a, b) => {
        if (a.projectedPoints !== null && b.projectedPoints !== null) return a.projectedPoints - b.projectedPoints;
        if (a.projectedPoints !== null) return 1;
        if (b.projectedPoints !== null) return -1;
        return (b.rank ?? Infinity) - (a.rank ?? Infinity);
      });
    const dropCandidate = withRank[0];
    if (verdictFor(dropCandidate.player.sleeperPlayerId, recommendations) === "start") continue;

    const rankedFreeAgent = (freeAgentsByPosition.get(position) ?? [])
      .filter((fa) => fa.sleeperPlayerId)
      // A preseason draft-board rank doesn't know a player went on
      // season-ending IR mid-season — never propose adding someone who
      // can't actually play, same hard-fact bar bestBenchOption already
      // holds a bench starter candidate to.
      .filter((fa) => fa.injuryStatus === null || !OUT_INJURY_STATUSES.has(fa.injuryStatus))
      .map((fa) => ({ fa, rank: ranks.bySleeperId.get(fa.sleeperPlayerId!) }))
      .filter((x): x is { fa: FreeAgentCandidate; rank: number } => x.rank !== undefined)
      .sort((a, b) => a.rank - b.rank)[0];

    let bestFreeAgent: { fa: FreeAgentCandidate; rank: number | null } | undefined = rankedFreeAgent;
    let reason: string | null = null;

    // Handcuff override — takes priority over the rank-based pick above
    // when it fires (see HANDCUFF_TRIGGER_STATUSES's comment for the real
    // strategy reasoning).
    const handcuff = findHandcuffMatch(position, starters, freeAgentsByPosition.get(position) ?? [], depthChartsByTeamPosition);
    if (handcuff) {
      const handcuffRank = handcuff.fa.sleeperPlayerId ? (ranks.bySleeperId.get(handcuff.fa.sleeperPlayerId) ?? null) : null;
      bestFreeAgent = { fa: handcuff.fa, rank: handcuffRank };
      reason = `${handcuff.starterName} is ${handcuff.starterInjuryStatus.toLowerCase().replace("_", " ")} — this free agent is their direct backup on the real depth chart, a higher-confidence pickup than the generic best-ranked option at ${position}.`;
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

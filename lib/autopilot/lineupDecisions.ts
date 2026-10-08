// Pure decision logic — no DB/ESPN calls in here, so it's testable with
// plain data in, decisions out. Reuses the same same-position bench-
// comparison shape as extension/components/sidebar/SyncedRosterPlan.tsx's
// findSuggestion, but gated by a stricter, explainable trigger since
// nothing here has a human confirming it before it fires: a suggestion a
// person can shrug off is fine to base on "any better-ranked bench player
// exists"; a swap that just happens on its own needs a real reason.
import { IR_SLOT_ID, FLEX_SLOT_ID } from "@/lib/espn/client";

// ESPN's own confirmed injuryStatus values (see lib/espn/client.ts) —
// these two specifically mean "not playing this week." Exported — see
// waiverDecisions.ts's own use for a free-agent candidate, same hard-fact
// filter the bench-comparison logic below already applies.
export const OUT_INJURY_STATUSES = new Set(["OUT", "INJURY_RESERVE"]);

// A starter/empty-slot occupying FLEX (lineupSlotId 23) can be swapped/
// filled from any of these positions, not just a single one — the roster's
// own lineupSlotId already tells us when this applies (a player sitting in
// slot 23 IS the proof FLEX is in play for them), so no separate
// league-settings flag needs threading through here.
const FLEX_ELIGIBLE_POSITIONS = new Set(["RB", "WR", "TE"]);

// Minimum projected-points edge required to swap on projections ALONE
// (verdict/injury triggers below are qualitative and need no margin — a
// "sit" call or an injury is real regardless of point spread). Real
// projections carry real variance; a 0.9-point edge (confirmed live: a
// real McCaffrey-over-Taylor swap fired on exactly that before this
// constant existed) is inside normal projection noise, not a genuine
// signal. Single named constant, not buried in the comparison itself, so
// it's the one place to change if this should be looser/tighter — see the
// plan notes for turning this into a real per-league setting instead of a
// code constant, if that's ever wanted.
const PROJECTION_SWAP_MARGIN = 2;

export interface DecisionRosterPlayer {
  espnPlayerId: number;
  sleeperPlayerId: string | null;
  name: string;
  position: string | null;
  // Sleeper-convention team abbreviation, or null for a D/ST slot's own
  // "player" entry — only actually consulted by waiverDecisions.ts's
  // handcuff detection (needs to know an injured starter's own NFL team to
  // look up their real depth-chart backup).
  team: string | null;
  lineupSlotId: number;
  isStarter: boolean;
  injuryStatus: string | null;
  // This week's real ESPN projection (see lib/espn/client.ts's
  // extractProjectedPoints) — null when ESPN hasn't published one yet, not
  // the same as "projected to score zero."
  projectedPoints: number | null;
  // False for ESPN's own "Undroppable" players — see
  // lib/espn/client.ts's EspnRosterEntryDetailed.droppable. Only actually
  // consulted by waiverDecisions.ts's drop-candidate selection; carried
  // here since DecisionRosterPlayer is the one shared roster-player shape
  // both decision engines read from.
  droppable: boolean;
  // This player's NFL team has no game this scoringPeriodId — see
  // lib/espn/client.ts's EspnRosterEntryDetailed.onBye. Distinct from
  // injuryStatus (a bye-week player is never OUT/INJURY_RESERVE) and from
  // projectedPoints being null (ESPN omits a projection for other reasons
  // too, e.g. very early preseason) — this is the one unambiguous signal
  // that a starter genuinely cannot score this week.
  onBye: boolean;
  // This player's NFL game has already kicked off — see
  // lib/espn/client.ts's EspnRosterEntryDetailed.gameLocked. ESPN rejects
  // any lineup transaction touching a locked player outright, so this is
  // a hard stop on both sides of a swap, not a preference like the
  // filters above.
  gameLocked: boolean;
}

export interface DecisionEmptySlot {
  lineupSlotId: number;
  position: string;
}

export interface WeeklyRecommendation {
  sleeperPlayerId: string;
  // "cannot-play" is distinct from "sit" — Claude only uses it when
  // recentNews makes clear a player is categorically unable to play
  // (exempt list, suspended, ruled out), not for an ordinary value
  // judgment. Treated with the same swap urgency as OUT/INJURY_RESERVE
  // below, since the structured injuryStatus field this engine otherwise
  // reads often has no clean value for that situation at all — see
  // lib/claude/prompts.ts's system prompt for the exact guidance.
  verdict: "start" | "sit" | "flex-toss-up" | "cannot-play" | null;
}

export interface DraftBoardRank {
  sleeperPlayerId: string;
  position: string;
  rank: number;
}

// Explains a starter Auto-Pilot deliberately left alone — the inverse of a
// "swap" LineupDecision, built from the exact same per-starter comparison
// (bestBenchOption, verdict, injury/bye/projection checks) rather than a
// second pass that could silently drift from what the engine actually
// decided. Never executable — there's no action to take on a hold, only an
// explanation — which is why this is a separate type from LineupDecision
// rather than a new "kind" folded into that union; every LineupDecision
// consumer (the cron's execution loop especially) should never need to
// know holds exist at all.
export interface LineupHold {
  espnPlayerId: number;
  name: string;
  lineupSlotId: number;
  reason: string;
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
    }
  | {
      kind: "moveToIR";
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
// (never swap a bad starter for a recommendation that's itself bad),
// anyone OUT/INJURY_RESERVE (never offer someone who can't play as the
// replacement — a real gap this fixes: nothing previously stopped an
// injured bench player from being suggested as the upgrade), and anyone
// already claimed by an earlier decision in this same pass (one bench
// player can only cover one gap).
//
// Ranked by this week's real ESPN projection when both candidates being
// compared have one — a week-specific, matchup-aware number beats the
// static preseason draft-board rank for "who should play this week."
// Falls back to rank for a player ESPN hasn't projected yet (very early
// preseason, a bye week) rather than treating a missing projection as
// worse than any real number.
function bestBenchOption(
  position: string,
  bench: DecisionRosterPlayer[],
  claimedEspnPlayerIds: Set<number>,
  ranks: RankLookup,
  recommendations: Map<string, WeeklyRecommendation["verdict"]>,
  // True when the starter/slot being filled is FLEX itself (lineupSlotId
  // 23) — widens the candidate pool to any of FLEX_ELIGIBLE_POSITIONS
  // instead of requiring an exact match against `position`.
  flexEligible = false
): { player: DecisionRosterPlayer; rank: number | null; projectedPoints: number | null } | null {
  const candidates = bench
    .filter((b) => (flexEligible ? b.position !== null && FLEX_ELIGIBLE_POSITIONS.has(b.position) : b.position === position))
    .filter((b) => b.sleeperPlayerId && !claimedEspnPlayerIds.has(b.espnPlayerId))
    .filter((b) => {
      const v = verdictFor(b.sleeperPlayerId, recommendations);
      return v !== "sit" && v !== "cannot-play";
    })
    .filter((b) => b.injuryStatus === null || !OUT_INJURY_STATUSES.has(b.injuryStatus))
    .filter((b) => !b.onBye)
    .filter((b) => !b.gameLocked)
    .map((b) => ({ player: b, rank: ranks.bySleeperId.get(b.sleeperPlayerId!) ?? null, projectedPoints: b.projectedPoints }))
    .filter((b) => b.rank !== null || b.projectedPoints !== null);

  candidates.sort((a, b) => {
    if (a.projectedPoints !== null && b.projectedPoints !== null) return b.projectedPoints - a.projectedPoints;
    if (a.projectedPoints !== null) return -1;
    if (b.projectedPoints !== null) return 1;
    return (a.rank ?? Infinity) - (b.rank ?? Infinity);
  });
  return candidates[0] ?? null;
}

export function computeLineupDecisions(
  roster: DecisionRosterPlayer[],
  emptySlots: DecisionEmptySlot[],
  recommendationsInput: WeeklyRecommendation[],
  draftBoardInput: DraftBoardRank[],
  // Total IR slots this league has (lib/espn/client.ts's
  // EspnLeagueSettingsSummary.lineupSlotCounts[String(IR_SLOT_ID)]) — 0
  // for a league without one, in which case no moveToIR decision is ever
  // proposed. Not the same as "currently open" — occupied slots are
  // computed from `roster` itself below.
  irSlotCount = 0,
  // A standing, user-set "never touch this player" list
  // (autopilot_protected_players) — deliberately excluded from BOTH sides
  // of every decision here (never proposed as a swap-out starter, and
  // never proposed as a swap-in/fill/IR bench candidate either), the
  // simplest, most literal reading of "protect": a protected player is
  // effectively invisible to this engine, not just safe from being
  // benched. Bench-side exclusion happens once, below, rather than at
  // every one of bestBenchOption's several call sites.
  protectedSleeperIds: Set<string> = new Set(),
  // False (default) for every existing caller. True for
  // app/api/cron/autopilot-lineup-recheck/route.ts's hourly-on-game-days
  // safety pass, which — unlike the once-daily decide pass — executes
  // immediately with no review window (there's no time for one this close
  // to kickoff). That's fine for a hard, factual trigger (cannotPlay,
  // OUT/INJURY_RESERVE, onBye — nobody would rationally want those
  // overridden), but NOT fine for the softer, judgment-call triggers
  // (verdict "sit", a marginal projection edge) — a user could have
  // explicitly cancelled exactly one of those hours earlier during the
  // real review window, and this function has no memory of that
  // cancellation, so re-running it unrestricted on an unchanged roster
  // would just silently re-propose (and, for that caller, immediately
  // re-execute) the very thing they said no to. urgentOnly narrows the
  // swap trigger to only the hard signals, leaving `fill` (an empty slot
  // is a strictly one-sided improvement, never a real judgment call) and
  // `moveToIR` (gated on the factual INJURY_RESERVE status alone)
  // unaffected either way.
  urgentOnly: boolean = false
): { decisions: LineupDecision[]; holds: LineupHold[] } {
  const recommendations = new Map(recommendationsInput.map((r) => [r.sleeperPlayerId, r.verdict]));
  const ranks = buildRankLookup(draftBoardInput);
  const bench = roster.filter((p) => !p.isStarter && !(p.sleeperPlayerId && protectedSleeperIds.has(p.sleeperPlayerId)));
  const claimedEspnPlayerIds = new Set<number>();
  const decisions: LineupDecision[] = [];
  const holds: LineupHold[] = [];

  for (const starter of roster.filter((p) => p.isStarter)) {
    if (!starter.position) continue;
    if (starter.sleeperPlayerId && protectedSleeperIds.has(starter.sleeperPlayerId)) {
      holds.push({
        espnPlayerId: starter.espnPlayerId,
        name: starter.name,
        lineupSlotId: starter.lineupSlotId,
        reason: `${starter.name} is on your protected list — Auto-Pilot never benches a protected player.`,
      });
      continue;
    }
    // A locked starter's game has already kicked off — ESPN would reject
    // benching them outright, so there's nothing to decide here at all.
    if (starter.gameLocked) {
      holds.push({
        espnPlayerId: starter.espnPlayerId,
        name: starter.name,
        lineupSlotId: starter.lineupSlotId,
        reason: `${starter.name}'s game has already started — locked in for this week regardless of anything else.`,
      });
      continue;
    }

    const starterFlexEligible = starter.lineupSlotId === FLEX_SLOT_ID;
    const option = bestBenchOption(starter.position, bench, claimedEspnPlayerIds, ranks, recommendations, starterFlexEligible);
    if (!option) {
      holds.push({
        espnPlayerId: starter.espnPlayerId,
        name: starter.name,
        lineupSlotId: starter.lineupSlotId,
        reason: starterFlexEligible
          ? "No RB/WR/TE on the bench to even compare against for this FLEX spot."
          : `No ${starter.position} on the bench to even compare against.`,
      });
      continue;
    }

    const verdict = verdictFor(starter.sleeperPlayerId, recommendations);
    const isOutInjury = starter.injuryStatus !== null && OUT_INJURY_STATUSES.has(starter.injuryStatus);
    // "cannot-play" gets the exact same urgency as OUT/INJURY_RESERVE —
    // Claude only assigns it when news makes clear the player is
    // categorically unable to play (exempt list, suspended, etc.), which
    // the structured injuryStatus field frequently has no clean value for
    // at all. See lib/claude/prompts.ts's system prompt.
    const cannotPlay = verdict === "cannot-play";
    // A real, week-specific trigger on its own — not just a tiebreaker for
    // which bench player to swap in — independent of verdict/injury. Gated
    // by PROJECTION_SWAP_MARGIN (unlike verdict/injury, which need no
    // margin — those are qualitative, real regardless of point spread).
    const isProjectionUpgrade =
      starter.projectedPoints !== null &&
      option.projectedPoints !== null &&
      option.projectedPoints - starter.projectedPoints >= PROJECTION_SWAP_MARGIN;
    // A "sit" verdict is real, qualitative judgment Claude might have
    // genuine information behind (a buried depth chart note, a game-script
    // read) — but it must never win out over a bench option that's ALSO
    // worse by the one hard number both players share. Real, confirmed
    // production incident, 2026-10 (see executeAutopilotForLeague.ts's own
    // comment on the Cam Skattebo case this exact gap already caused
    // once): three separate "sit"-triggered swaps proposed benching the
    // HIGHER-projected starter for a LOWER-projected bench option —
    // strictly backwards, regardless of whatever the verdict's qualitative
    // reasoning claimed. A credible "sit" still needs no POSITIVE margin
    // (unlike isProjectionUpgrade below — this stays a qualitative trigger,
    // not a quantitative one), just needs to not be flatly contradicted by
    // the numbers in the wrong direction.
    const sitVerdictIsCredible =
      verdict === "sit" &&
      (starter.projectedPoints === null || option.projectedPoints === null || option.projectedPoints >= starter.projectedPoints);
    // urgentOnly drops the two judgment-call triggers (verdict "sit", a
    // marginal projection edge) — see this function's own param comment
    // for why an immediate-execute caller can't safely act on those.
    const swapTriggered = urgentOnly ? cannotPlay || isOutInjury || starter.onBye : sitVerdictIsCredible || cannotPlay || isOutInjury || starter.onBye || isProjectionUpgrade;
    if (!swapTriggered) {
      // Same comparison the swap trigger above just failed, narrated
      // instead of discarded — this is the actual "why is McCaffrey still
      // in at RB1" case: a real bench alternative exists, but nothing about
      // it clears the bar to act on.
      const verdictClause =
        verdict === "start"
          ? `Verdict "start" this week`
          : verdict === "flex-toss-up"
            ? "Rated a toss-up, not a clear downgrade"
            : verdict === "sit"
              ? `Verdict "sit", but the bench option projects lower too — not a credible swap`
              : "No injury, bye, or sit-verdict signal";
      const edge = option.projectedPoints !== null && starter.projectedPoints !== null ? option.projectedPoints - starter.projectedPoints : null;
      const comparisonClause =
        edge !== null
          ? edge > 0
            ? ` — bench's ${option.player.name} projects ${edge.toFixed(1)} pt${edge === 1 ? "" : "s"} higher, but that's under the ${PROJECTION_SWAP_MARGIN}-pt bar to trigger a swap`
            : ` — projected ${starter.projectedPoints!.toFixed(1)} pts vs bench's best of ${option.projectedPoints!.toFixed(1)}`
          : ` — ranked ahead of the best bench option (#${option.rank ?? "unranked"})`;
      holds.push({
        espnPlayerId: starter.espnPlayerId,
        name: starter.name,
        lineupSlotId: starter.lineupSlotId,
        reason: `${verdictClause}${comparisonClause}.`,
      });
      continue;
    }

    claimedEspnPlayerIds.add(option.player.espnPlayerId);

    const pointsClause =
      option.projectedPoints !== null && starter.projectedPoints !== null
        ? `${option.player.name} projected ${option.projectedPoints.toFixed(1)} pts vs ${starter.name}'s ${starter.projectedPoints.toFixed(1)} pts this week`
        : option.rank !== null
          ? `better-ranked bench option available (#${option.rank})`
          : "bench option available (unranked, but eligible and healthy)";
    const reason =
      cannotPlay
        ? `Can't play this week (per recent news) — ${pointsClause}.`
        : sitVerdictIsCredible
          ? `Verdict "sit" this week — ${pointsClause}.`
          : isOutInjury
            ? `Injury status ${starter.injuryStatus} — ${pointsClause}.`
            : starter.onBye
              ? `${starter.name} is on a bye this week — ${pointsClause}.`
              : `${pointsClause.charAt(0).toUpperCase()}${pointsClause.slice(1)}.`;

    decisions.push({
      kind: "swap",
      starterEspnPlayerId: starter.espnPlayerId,
      starterName: starter.name,
      starterLineupSlotId: starter.lineupSlotId,
      benchEspnPlayerId: option.player.espnPlayerId,
      benchName: option.player.name,
      benchLineupSlotId: option.player.lineupSlotId,
      reason,
    });
  }

  // A truly empty slot is a strictly one-sided improvement — no downside
  // to filling it with any ranked bench player at that position, no "sit"
  // trigger needed the way a swap needs one.
  for (const slot of emptySlots) {
    const option = bestBenchOption(slot.position, bench, claimedEspnPlayerIds, ranks, recommendations, slot.lineupSlotId === FLEX_SLOT_ID);
    if (!option) continue;

    claimedEspnPlayerIds.add(option.player.espnPlayerId);
    decisions.push({
      kind: "fill",
      emptySlotLineupId: slot.lineupSlotId,
      benchEspnPlayerId: option.player.espnPlayerId,
      benchName: option.player.name,
      benchLineupSlotId: option.player.lineupSlotId,
      reason:
        option.projectedPoints !== null
          ? `Empty starter slot — ${option.player.name} projected ${option.projectedPoints.toFixed(1)} pts this week.`
          : option.rank !== null
            ? `Empty starter slot, ranked bench option available (#${option.rank}).`
            : `Empty starter slot — ${option.player.name} is eligible and healthy.`,
    });
  }

  // Confirmed via a real captured move: a plain LINEUP transaction,
  // fromLineupSlotId <bench slot> to IR_SLOT_ID, always instant. Frees a
  // real bench spot for someone who can actually play — bench-only (never
  // a starter still in their starting slot; the swap loop above already
  // handles benching an OUT/INJURY_RESERVE starter if a replacement
  // exists, and moving a starter straight to IR without that intermediate
  // step isn't something this has ever executed or captured).
  //
  // Deliberately narrower than OUT_INJURY_STATUSES here: the real captured
  // IR move was for a player whose injuryStatus was specifically
  // INJURY_RESERVE, not a plain OUT. Most fantasy platforms restrict the IR
  // slot to an actual IR designation (a player OUT for one game usually
  // isn't IR-eligible) — real ESPN leagues would likely reject the
  // transaction otherwise, so this only proposes the confirmed-working
  // case rather than assuming OUT behaves the same way.
  if (irSlotCount > 0) {
    let openIRSlots = irSlotCount - bench.filter((p) => p.lineupSlotId === IR_SLOT_ID).length;
    const irEligible = bench.filter(
      (p) => p.lineupSlotId !== IR_SLOT_ID && !claimedEspnPlayerIds.has(p.espnPlayerId) && p.injuryStatus === "INJURY_RESERVE"
    );
    for (const player of irEligible) {
      if (openIRSlots <= 0) break;
      claimedEspnPlayerIds.add(player.espnPlayerId);
      openIRSlots--;
      decisions.push({
        kind: "moveToIR",
        benchEspnPlayerId: player.espnPlayerId,
        benchName: player.name,
        benchLineupSlotId: player.lineupSlotId,
        reason: `Injury status ${player.injuryStatus} — moving to IR frees a bench spot.`,
      });
    }
  }

  return { decisions, holds };
}

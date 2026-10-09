import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { postEspnLineupTransaction, postEspnWaiverTransaction, postEspnFreeAgentTransaction, type EspnLineupMoveItem } from "@/lib/espn/write";
import { getEspnTeamRosterDetailed, IR_SLOT_ID } from "@/lib/espn/client";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";
import { logEspnAction } from "@/lib/audit/logEspnAction";
import { computeFaabBid, type FaabAggressiveness } from "@/lib/autopilot/faabBid";
import { OUT_INJURY_STATUSES, type LineupDecision } from "@/lib/autopilot/lineupDecisions";
import type { WaiverDecision } from "@/lib/autopilot/waiverDecisions";
import type { AutopilotLeagueRow, AutopilotRunResult } from "@/lib/autopilot/types";

interface PendingDecisionRow {
  id: string;
  kind: "lineup_swap" | "lineup_fill" | "lineup_ir" | "waiver_claim";
  decision_payload: LineupDecision | WaiverDecision;
}

// Resolves whether a specific ESPN player id is on this league's standing
// protected list right now — not at decide time (computeTeamDecisions
// already filtered against that snapshot), but at execute time, since the
// user could have protected a player during the hold window between the
// two. Protected players are keyed by sleeper_player_id
// (supabase/migrations/0027_autopilot_protected_players.sql); the pending
// decision only carries an ESPN player id, so this resolves through the
// same players.espn_player_id link the rest of this codebase already uses
// for that mapping.
async function isNowProtected(
  admin: ReturnType<typeof createAdminClient>,
  leagueId: string,
  espnPlayerId: number
): Promise<boolean> {
  const { data: playerRow } = await admin.from("players").select("sleeper_player_id").eq("espn_player_id", espnPlayerId).maybeSingle();
  if (!playerRow) return false;
  const { data: protectedRow } = await admin
    .from("autopilot_protected_players")
    .select("sleeper_player_id")
    .eq("league_id", leagueId)
    .eq("sleeper_player_id", playerRow.sleeper_player_id)
    .maybeSingle();
  return !!protectedRow;
}

// One league's real Auto-Pilot "execute" pass — the second half of the
// decide/hold/review/execute split (see decideAutopilotForLeague.ts's own
// comment, and the plan this came from). Reads today's still-`pending`
// rows this league's decide pass queued in autopilot_pending_decisions and
// runs each one using its exact stored decision_payload — never
// recomputed, so what a user reviewed before cancelling (or didn't) is
// always exactly what runs. This is the direct continuation of
// runAutopilotForLeague.ts's old single-phase execution loop; every ESPN
// call and audit_log shape below is unchanged from it.
//
// onlyPendingIds exists for exactly two callers — app/api/extension/
// espn-autopilot-connect/route.ts and app/api/cron/autopilot-lineup-recheck/
// route.ts — both of which decide and execute in the same request and want
// their own fresh decisions to run immediately rather than wait out the
// normal hold window. Deliberately scoped to specific ids rather than a
// blanket "ignore the hold window" boolean (a real bug that shape had,
// confirmed live 2026-09-27: the hourly lineup-recheck's execute call used
// to ignore execute_after entirely, which meant it didn't just run its own
// urgent decisions early — it ALSO force-executed any OTHER still-pending,
// non-urgent decision for the league, including a soft "sit" verdict swap
// the regular daily decide had queued hours earlier specifically to sit in
// a real, cancellable 2-hour review window. That swap fired 8 minutes
// before its own stated execute_after, silently re-applying a stale
// lineup call directly over a user's deliberate manual correction made
// during that window — the exact "no memory of what a human already did"
// failure this whole decide/hold/review/execute split exists to prevent,
// just via a different door than the one the original design worried
// about). Passing the exact ids this same decide call just returned makes
// that impossible: this can only ever touch decisions from the current
// request, never something still legitimately sitting in someone else's
// review window. Every other caller (the daily cron) leaves this unset
// and respects execute_after normally.
export async function executeAutopilotForLeague(
  league: AutopilotLeagueRow,
  admin: ReturnType<typeof createAdminClient>,
  options: { onlyPendingIds?: string[] } = {}
): Promise<AutopilotRunResult> {
  try {
    const entitled = await hasActiveAutopilot(league.user_id);
    if (!entitled) {
      return { leagueId: league.id, status: "skipped_not_entitled" };
    }

    if (options.onlyPendingIds && options.onlyPendingIds.length === 0) {
      return { leagueId: league.id, status: "no_pending_decisions" };
    }

    // Real, confirmed incident, 2026-10-09: a league left disabled for
    // weeks meant nothing ever ran to execute OR expire its queued
    // decisions — they just sat as "pending" indefinitely. Re-enabling
    // the league surfaced three-day-old decisions, built from signals
    // (and, in this exact case, pre-dating real bug fixes) that were
    // long since stale, with nothing stopping them from executing the
    // instant they became eligible again. A decision is only ever
    // actually meant to wait out its short DECIDE_HOLD_HOURS review
    // window (2h) before the next daily execute picks it up — anything
    // still sitting unexecuted a full day past that is presumptively
    // stale and gets expired below instead of ever being blindly run.
    if (!options.onlyPendingIds) {
      const staleThreshold = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: staleRows } = await admin
        .from("autopilot_pending_decisions")
        .select("id")
        .eq("league_id", league.id)
        .eq("status", "pending")
        .lt("execute_after", staleThreshold);
      if (staleRows && staleRows.length > 0) {
        await admin
          .from("autopilot_pending_decisions")
          .update({ status: "failed", executed_at: new Date().toISOString() })
          .in(
            "id",
            staleRows.map((r) => r.id)
          );
      }
    }

    let pendingQuery = admin
      .from("autopilot_pending_decisions")
      .select("id, kind, decision_payload")
      .eq("league_id", league.id)
      .eq("status", "pending");
    pendingQuery = options.onlyPendingIds
      ? pendingQuery.in("id", options.onlyPendingIds)
      : pendingQuery.lte("execute_after", new Date().toISOString());
    const { data: pendingRows, error: pendingError } = await pendingQuery;
    if (pendingError) throw new Error(`Couldn't load pending decisions: ${pendingError.message}`);
    const pending = (pendingRows ?? []) as PendingDecisionRow[];
    if (pending.length === 0) {
      return { leagueId: league.id, status: "no_pending_decisions" };
    }

    const auth = {
      espnS2: decryptSecret(league.espn_s2_encrypted),
      swid: decryptSecret(league.espn_swid_encrypted),
    };
    // Fresh, real-time ESPN state — scoringPeriodId, settings, and
    // transaction/FAAB counters can genuinely change during the hold
    // window (a manual claim, week rolling over), so this deliberately
    // does NOT reuse whatever decideAutopilotForLeague.ts saw. Only the
    // decisions THEMSELVES (what to add/drop/swap, and why) come from the
    // stored decision_payload — this is the cheap, read-only roster fetch
    // computeTeamDecisions.ts itself calls, not a full recompute of
    // lineupDecisions/waiverDecisions.
    const detailed = await getEspnTeamRosterDetailed(league.espn_league_id, Number(league.season), league.espn_team_id, auth);

    const lineupRows = pending.filter((row): row is PendingDecisionRow & { decision_payload: LineupDecision } => row.kind !== "waiver_claim");
    const waiverRows = pending.filter((row): row is PendingDecisionRow & { decision_payload: WaiverDecision } => row.kind === "waiver_claim");

    let executed = 0;
    for (const row of lineupRows) {
      const decision = row.decision_payload;
      const protectedEspnPlayerId =
        decision.kind === "swap" ? decision.starterEspnPlayerId : decision.kind === "moveToIR" ? decision.benchEspnPlayerId : null;
      if (protectedEspnPlayerId !== null && (await isNowProtected(admin, league.id, protectedEspnPlayerId))) {
        await admin
          .from("autopilot_pending_decisions")
          .update({ status: "failed", executed_at: new Date().toISOString() })
          .eq("id", row.id);
        await logEspnAction({
          userId: league.user_id,
          actor: "autopilot",
          leagueId: league.id,
          espnLeagueId: league.espn_league_id,
          espnTeamId: league.espn_team_id,
          action: decision.kind === "swap" ? "autopilot_lineup_swap" : "autopilot_lineup_ir",
          requestPayload: { decision, reason: decision.reason },
          resultStatus: "error",
          errorMessage: "Skipped — this player was added to your protected list after Auto-Pilot decided this.",
        });
        continue;
      }

      // A decision can sit queued for up to DECIDE_HOLD_HOURS (2h) before
      // this runs — real gap found live, 2026-10-07, same shape as the
      // hold-window incident this file's own onlyPendingIds fix addressed:
      // decide correctly picked a healthy bench player to swap/fill in,
      // but nothing re-verified that was STILL true by the time this
      // actually executes. The fresh detailed.players fetch above already
      // has current data for free — just needed to actually be checked
      // for the specific player about to be brought IN.
      const incomingEspnPlayerId = decision.kind === "swap" || decision.kind === "fill" ? decision.benchEspnPlayerId : null;
      const incoming = incomingEspnPlayerId !== null ? detailed.players.find((p) => p.espnPlayerId === incomingEspnPlayerId) : undefined;
      if (incoming && (incoming.onBye || (incoming.injuryStatus !== null && OUT_INJURY_STATUSES.has(incoming.injuryStatus)))) {
        await admin
          .from("autopilot_pending_decisions")
          .update({ status: "failed", executed_at: new Date().toISOString() })
          .eq("id", row.id);
        await logEspnAction({
          userId: league.user_id,
          actor: "autopilot",
          leagueId: league.id,
          espnLeagueId: league.espn_league_id,
          espnTeamId: league.espn_team_id,
          action: decision.kind === "swap" ? "autopilot_lineup_swap" : "autopilot_lineup_fill",
          requestPayload: { decision, reason: decision.reason },
          resultStatus: "error",
          errorMessage: `Skipped — ${incoming.name} ${incoming.onBye ? "went on bye" : `became ${incoming.injuryStatus}`} after Auto-Pilot decided this, before it actually ran.`,
        });
        continue;
      }

      const items: EspnLineupMoveItem[] =
        decision.kind === "swap"
          ? [
              { playerId: decision.starterEspnPlayerId, fromLineupSlotId: decision.starterLineupSlotId, toLineupSlotId: decision.benchLineupSlotId },
              { playerId: decision.benchEspnPlayerId, fromLineupSlotId: decision.benchLineupSlotId, toLineupSlotId: decision.starterLineupSlotId },
            ]
          : decision.kind === "fill"
            ? [{ playerId: decision.benchEspnPlayerId, fromLineupSlotId: decision.benchLineupSlotId, toLineupSlotId: decision.emptySlotLineupId }]
            : [{ playerId: decision.benchEspnPlayerId, fromLineupSlotId: decision.benchLineupSlotId, toLineupSlotId: IR_SLOT_ID }];
      const action =
        decision.kind === "swap" ? "autopilot_lineup_swap" : decision.kind === "fill" ? "autopilot_lineup_fill" : "autopilot_lineup_ir";

      try {
        const result = await postEspnLineupTransaction(
          league.espn_league_id,
          Number(league.season),
          league.espn_team_id,
          detailed.scoringPeriodId,
          items,
          auth
        );
        // See lib/espn/write.ts's postEspnCancelTransaction comment — a
        // ROSTER transaction going pending isn't confirmed possible, but
        // isn't proven impossible either. Logged honestly either way
        // rather than assuming success.
        await logEspnAction({
          userId: league.user_id,
          actor: "autopilot",
          leagueId: league.id,
          espnLeagueId: league.espn_league_id,
          espnTeamId: league.espn_team_id,
          action,
          requestPayload: { items, reason: decision.reason },
          resultStatus: result.isPending ? "error" : "success",
          responsePayload: result,
          ...(result.isPending ? { errorMessage: "ESPN queued this instead of applying it (isPending)." } : {}),
        });
        await admin
          .from("autopilot_pending_decisions")
          .update({ status: result.isPending ? "failed" : "executed", executed_at: new Date().toISOString() })
          .eq("id", row.id);
        if (!result.isPending) executed++;
      } catch (err) {
        const message = err instanceof Error ? err.message : "ESPN rejected this move.";
        await logEspnAction({
          userId: league.user_id,
          actor: "autopilot",
          leagueId: league.id,
          espnLeagueId: league.espn_league_id,
          espnTeamId: league.espn_team_id,
          action,
          requestPayload: { items, reason: decision.reason },
          resultStatus: "error",
          errorMessage: message,
        });
        await admin
          .from("autopilot_pending_decisions")
          .update({ status: "failed", executed_at: new Date().toISOString() })
          .eq("id", row.id);
      }
    }

    // Confirmed via a real captured mTransactions2 response (the league's
    // own "Transaction Counter" page): acquisitionLimit is the
    // season-cumulative cap, matchupAcquisitionLimit the per-week one,
    // both -1 ("no limit") normalized to null by lib/espn/client.ts.
    // Blindly claiming past either would just get rejected by ESPN, but
    // checking here means a skipped claim is logged as a deliberate
    // advisory rather than surfacing as a confusing ESPN error.
    const seasonLimit = detailed.settings.acquisitionLimit;
    const seasonUsed = detailed.transactionCounter?.acquisitions ?? 0;
    const seasonRemaining = seasonLimit === null ? Infinity : Math.max(0, seasonLimit - seasonUsed);
    const weeklyLimit = detailed.settings.matchupAcquisitionLimit;
    const weeklyUsed = detailed.transactionCounter?.matchupAcquisitionTotals[String(detailed.scoringPeriodId)] ?? 0;
    const weeklyRemaining = weeklyLimit === null ? Infinity : Math.max(0, weeklyLimit - weeklyUsed);
    const acquisitionsRemaining = Math.min(seasonRemaining, weeklyRemaining);

    // Confirmed via a real captured pending FAAB claim: acquisitionBudget
    // is the league-wide total, acquisitionBudgetSpent only reflects
    // ESPN-processed spend — it was never confirmed whether a still-
    // PENDING bid already counts against it, so this subtracts this
    // team's own pending FAAB bid amounts too. Worst case if ESPN's own
    // acquisitionBudgetSpent already includes them, this under-counts
    // remaining budget (bids smaller than they could be) rather than
    // over-committing past what's actually left — the safe direction to
    // be wrong in for spending real budget autonomously.
    const pendingFaabSpend = detailed.pendingTransactions.reduce((sum, t) => sum + (t.bidAmount ?? 0), 0);
    let faabBudgetRemaining =
      detailed.settings.acquisitionBudget === null
        ? null
        : Math.max(0, detailed.settings.acquisitionBudget - (detailed.transactionCounter?.acquisitionBudgetSpent ?? 0) - pendingFaabSpend);

    let waiversExecuted = 0;
    for (const row of waiverRows) {
      const decision = row.decision_payload;
      if (await isNowProtected(admin, league.id, decision.dropEspnPlayerId)) {
        await admin
          .from("autopilot_pending_decisions")
          .update({ status: "failed", executed_at: new Date().toISOString() })
          .eq("id", row.id);
        await logEspnAction({
          userId: league.user_id,
          actor: "autopilot",
          leagueId: league.id,
          espnLeagueId: league.espn_league_id,
          espnTeamId: league.espn_team_id,
          action: "autopilot_waiver_claim",
          requestPayload: { ...decision },
          resultStatus: "error",
          errorMessage: "Skipped — the drop candidate was added to your protected list after Auto-Pilot decided this.",
        });
        continue;
      }

      const isFaab = detailed.settings.waiverType === "faab";
      if (waiversExecuted >= acquisitionsRemaining) {
        await logEspnAction({
          userId: league.user_id,
          actor: "autopilot",
          leagueId: league.id,
          espnLeagueId: league.espn_league_id,
          espnTeamId: league.espn_team_id,
          action: "autopilot_waiver_advisory",
          requestPayload: { ...decision },
          resultStatus: "success",
          responsePayload: {
            note: "Skipped — league's acquisition limit reached.",
            seasonRemaining,
            weeklyRemaining,
          },
        });
        await admin
          .from("autopilot_pending_decisions")
          .update({ status: "failed", executed_at: new Date().toISOString() })
          .eq("id", row.id);
        continue;
      }
      // Only meaningful when isFaab — computed even for a rotating-
      // priority league for simplicity, just unused there.
      let faabBidAmount: number | null = null;
      if (isFaab) {
        if (faabBudgetRemaining === null || faabBudgetRemaining <= 0) {
          await logEspnAction({
            userId: league.user_id,
            actor: "autopilot",
            leagueId: league.id,
            espnLeagueId: league.espn_league_id,
            espnTeamId: league.espn_team_id,
            action: "autopilot_waiver_advisory",
            requestPayload: { ...decision },
            resultStatus: "success",
            responsePayload: {
              note:
                faabBudgetRemaining === null
                  ? "FAAB league — remaining budget unknown, needs manual review."
                  : "FAAB league — no budget remaining this claim would fit.",
            },
          });
          await admin
            .from("autopilot_pending_decisions")
            .update({ status: "failed", executed_at: new Date().toISOString() })
            .eq("id", row.id);
          continue;
        }
        // dropRank null (the drop candidate isn't ranked at all) is
        // treated as the largest possible rank improvement, same
        // direction as the rest of this project's "unranked is worse
        // than any ranked player" convention. addRank null now only
        // happens via waiverDecisions.ts's handcuff override (a real
        // depth-chart backup is often an unranked deep-bench player,
        // deliberately picked on confidence rather than rank) — the old
        // ownership%-based trending-pickup fallback that used to be the
        // other source of a null addRank was removed 2026-09-03 (see that
        // file's own comment), but a handcuff is exactly the kind of pick
        // worth guarding independently here too, since there's no numeric
        // gap to compute either way.
        const rankGap =
          decision.dropRank === null || decision.addRank === null ? Infinity : Math.max(0, decision.dropRank - decision.addRank);
        const aggressiveness: FaabAggressiveness = league.faab_bid_aggressiveness === "aggressive" ? "aggressive" : "conservative";
        faabBidAmount = computeFaabBid(Number.isFinite(rankGap) ? rankGap : 999, faabBudgetRemaining, aggressiveness);
      }
      try {
        // Confirmed via two different real captures: a genuinely
        // uncontested player (status "FREEAGENT") and one actually
        // restricted by waivers (status "WAIVERS") need two different
        // transaction types — see lib/espn/write.ts's
        // postEspnFreeAgentTransaction vs postEspnWaiverTransaction.
        const result =
          decision.addStatus === "FREEAGENT"
            ? await postEspnFreeAgentTransaction(
                league.espn_league_id,
                Number(league.season),
                league.espn_team_id,
                detailed.scoringPeriodId,
                decision.addEspnPlayerId,
                decision.dropEspnPlayerId,
                auth
              )
            : // faabBidAmount is null for a rotating-priority league (the
              // confirmed bidAmount: null case) and a real dollar amount
              // for FAAB, computed above.
              await postEspnWaiverTransaction(
                league.espn_league_id,
                Number(league.season),
                league.espn_team_id,
                detailed.scoringPeriodId,
                decision.addEspnPlayerId,
                decision.dropEspnPlayerId,
                faabBidAmount,
                auth
              );
        // Unlike a ROSTER swap, a WAIVER claim going pending is the
        // normal, expected outcome (a genuine queued claim processed on
        // the league's scheduled day) — not an error condition. A
        // FREEAGENT claim is confirmed to always execute instantly, so
        // this success branch covers both cases correctly either way.
        await logEspnAction({
          userId: league.user_id,
          actor: "autopilot",
          leagueId: league.id,
          espnLeagueId: league.espn_league_id,
          espnTeamId: league.espn_team_id,
          action: "autopilot_waiver_claim",
          requestPayload: { ...decision, faabBidAmount },
          resultStatus: "success",
          responsePayload: result,
        });
        await admin
          .from("autopilot_pending_decisions")
          .update({ status: "executed", executed_at: new Date().toISOString() })
          .eq("id", row.id);
        waiversExecuted++;
        if (isFaab && faabBidAmount !== null && faabBudgetRemaining !== null) {
          faabBudgetRemaining -= faabBidAmount;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "ESPN rejected this claim.";
        await logEspnAction({
          userId: league.user_id,
          actor: "autopilot",
          leagueId: league.id,
          espnLeagueId: league.espn_league_id,
          espnTeamId: league.espn_team_id,
          action: "autopilot_waiver_claim",
          requestPayload: { ...decision },
          resultStatus: "error",
          errorMessage: message,
        });
        await admin
          .from("autopilot_pending_decisions")
          .update({ status: "failed", executed_at: new Date().toISOString() })
          .eq("id", row.id);
      }
    }

    return {
      leagueId: league.id,
      status: `executed_lineup_${executed}_of_${lineupRows.length}_waivers_${waiversExecuted}_of_${waiverRows.length}`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error.";
    await logEspnAction({
      userId: league.user_id,
      actor: "autopilot",
      leagueId: league.id,
      espnLeagueId: league.espn_league_id,
      espnTeamId: league.espn_team_id,
      action: "autopilot_sweep",
      requestPayload: {},
      resultStatus: "error",
      errorMessage: message,
    }).catch(() => {});
    return { leagueId: league.id, status: "error", detail: message };
  }
}

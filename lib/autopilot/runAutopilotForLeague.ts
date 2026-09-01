import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { postEspnLineupTransaction, postEspnWaiverTransaction, postEspnFreeAgentTransaction, type EspnLineupMoveItem } from "@/lib/espn/write";
import { IR_SLOT_ID } from "@/lib/espn/client";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";
import { logEspnAction } from "@/lib/audit/logEspnAction";
import { computeTeamDecisions } from "@/lib/autopilot/computeTeamDecisions";
import { computeFaabBid, type FaabAggressiveness } from "@/lib/autopilot/faabBid";

export interface AutopilotLeagueRow {
  id: string;
  user_id: string;
  espn_league_id: string;
  espn_team_id: number;
  season: string;
  espn_s2_encrypted: string;
  espn_swid_encrypted: string;
  settings_synced_at: string | null;
  team_name: string | null;
  faab_bid_aggressiveness: string | null;
}

export interface AutopilotRunResult {
  leagueId: string;
  status: string;
  detail?: string;
}

// One league's real Auto-Pilot pass: decide via
// lib/autopilot/computeTeamDecisions.ts, then execute and log every
// decision. Extracted verbatim from app/api/cron/autopilot-run/route.ts's
// per-league loop body so the daily cron sweep and a one-off "run this
// league right now" trigger (app/api/extension/espn-autopilot-connect/
// route.ts, fired the moment a league's autopilot_enabled first turns on)
// share the exact same decide-and-execute logic rather than risk two
// copies drifting apart. Never throws — every failure path logs via
// logEspnAction and returns a result instead, matching the cron route's
// original per-league try/catch.
export async function runAutopilotForLeague(
  league: AutopilotLeagueRow,
  admin: ReturnType<typeof createAdminClient>
): Promise<AutopilotRunResult> {
  try {
    const entitled = await hasActiveAutopilot(league.user_id);
    if (!entitled) {
      return { leagueId: league.id, status: "skipped_not_entitled" };
    }

    const auth = {
      espnS2: decryptSecret(league.espn_s2_encrypted),
      swid: decryptSecret(league.espn_swid_encrypted),
    };
    const { detailed, lineupDecisions, waiverDecisions } = await computeTeamDecisions({
      admin,
      leagueRowId: league.id,
      settingsSyncedAt: league.settings_synced_at,
      existingTeamName: league.team_name,
      espnLeagueId: league.espn_league_id,
      seasonYear: Number(league.season),
      espnTeamId: league.espn_team_id,
      auth,
    });

    let executed = 0;
    for (const decision of lineupDecisions) {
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
    for (const decision of waiverDecisions) {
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
          continue;
        }
        // dropRank null (the drop candidate isn't ranked at all) is
        // treated as the largest possible rank improvement, same
        // direction as the rest of this project's "unranked is worse
        // than any ranked player" convention. addRank null only happens
        // via waiverDecisions.ts's trending-pickup fallback (ownership%,
        // not rank), which only ever fires alongside a null dropRank — but
        // guarded independently here since there's no numeric gap to
        // compute either way.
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
      }
    }

    if (lineupDecisions.length === 0 && waiverDecisions.length === 0) {
      await logEspnAction({
        userId: league.user_id,
        actor: "autopilot",
        leagueId: league.id,
        espnLeagueId: league.espn_league_id,
        espnTeamId: league.espn_team_id,
        action: "autopilot_sweep",
        requestPayload: { scoringPeriodId: detailed.scoringPeriodId },
        resultStatus: "success",
        responsePayload: { playerCount: detailed.players.length, decisions: 0 },
      });
    }

    return {
      leagueId: league.id,
      status: `swept_lineup_${executed}_of_${lineupDecisions.length}_waivers_${waiversExecuted}_of_${waiverDecisions.length}`,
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

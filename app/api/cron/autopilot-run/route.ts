import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { postEspnLineupTransaction, postEspnWaiverTransaction, postEspnFreeAgentTransaction, type EspnLineupMoveItem } from "@/lib/espn/write";
import { IR_SLOT_ID } from "@/lib/espn/client";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";
import { logEspnAction } from "@/lib/audit/logEspnAction";
import { computeTeamDecisions } from "@/lib/autopilot/computeTeamDecisions";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";
import { syncPlayers } from "@/lib/players/sync";
import { refreshWeeklySignals } from "@/lib/signals/refresh";
import { generateWeeklyRecommendations } from "@/lib/recommendations/generate";

// Vercel's default function timeout (10s on Hobby) is well under what this
// route now actually takes — confirmed live: syncing the ~12k-player cache
// alone took ~11s in testing, before signals/recommendations/the per-league
// sweep even start. 60 is the Hobby-plan ceiling; a genuinely larger sweep
// (many leagues, many close calls needing a Claude call) could still exceed
// even this and needs revisiting if that happens, but this closes the gap
// between what the route now does and what Vercel was ever told to allow it.
export const maxDuration = 60;

// Feeds the decision engines' "verdict" trigger (lib/autopilot/
// lineupDecisions.ts's sit/start check) and the sleeper_player_id matching
// every decision depends on. Confirmed via a real production check: neither
// of these ever had a schedule anywhere — not in vercel.json, not a GitHub
// Action, nothing — despite their own route comments already flagging this
// as an open question ("whatever external caller POSTs x-cron-secret
// today"). That question was never actually answered; the recommendations
// table has been empty in production the whole time, meaning the "sit"
// trigger has never once fired live. Chained here (direct function calls,
// not a self-fetch — see lib/recommendations/generate.ts's comment on why)
// so the whole pipeline runs inside the one cron slot this project already
// has, in the right order, every day this route fires. Best-effort: a
// failure in any one step must never abort the actual autopilot sweep below
// it, which is why each is caught independently rather than let to throw.
async function refreshDecisionInputs(): Promise<void> {
  let nflState;
  try {
    nflState = await getNflState();
  } catch (err) {
    console.error("autopilot-run: couldn't resolve current NFL week", err);
    return;
  }

  try {
    await syncPlayers();
  } catch (err) {
    console.error("autopilot-run: players sync failed", err);
  }

  const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];
  // Mirrors lib/signals/closeCallFlags.ts's own choice: nothing meaningful
  // to refresh outside an active preseason/regular-season week.
  if (seasonType !== "PRE" && seasonType !== "REG") return;

  const apiKey = process.env.SPORTRADAR_API_KEY;
  const accessLevel = process.env.SPORTRADAR_ACCESS_LEVEL as "trial" | "production" | undefined;
  if (apiKey && accessLevel) {
    try {
      await refreshWeeklySignals({
        seasonYear: Number(nflState.season),
        seasonType,
        week: nflState.week,
        sportradarApiKey: apiKey,
        sportradarAccessLevel: accessLevel,
      });
    } catch (err) {
      console.error("autopilot-run: signals refresh failed", err);
    }
  } else {
    console.error("autopilot-run: Sportradar env vars not configured, skipping signals refresh");
  }

  try {
    await generateWeeklyRecommendations({ season: nflState.season, week: nflState.week, seasonType });
  } catch (err) {
    console.error("autopilot-run: recommendation generation failed", err);
  }
}

// Vercel's native Cron Jobs (see vercel.json) issue a GET with
// `Authorization: Bearer $CRON_SECRET` auto-attached — unlike the other
// cron routes in this codebase (signals/refresh, recommendations/generate),
// which predate vercel.json existing at all and are triggered by whatever
// external caller POSTs `x-cron-secret` today. Accepting both here so this
// route works identically whether fired by Vercel's scheduler or a manual
// curl during testing.
function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

// Sweeps every autopilot_enabled league, re-checks entitlement, and
// EXECUTES whatever lib/autopilot/computeTeamDecisions.ts decides (the
// same computation app/api/leagues/[id]/suggestions/route.ts uses to show
// free, non-executing suggestions to every connected ESPN league — this
// route is the paid half of that split, not a separate brain). Waiver
// claims only auto-execute for rotating-priority leagues — see the FAAB
// branch below for why a FAAB league gets an advisory log entry instead
// of a real bid.
//
// hasActiveAutopilot fails closed in production today regardless of what
// runs here — AUTOPILOT_PLAN_VARIANT_ID is unset until real billing exists
// (see that file's own comment), so every league in this sweep is currently
// skipped as unentitled in production. Only AUTOPILOT_DEV_BYPASS=true in
// local dev makes a league actually reach the ESPN fetch below.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  await refreshDecisionInputs();

  const admin = createAdminClient();
  const { data: leagues, error } = await admin
    .from("leagues")
    .select("*")
    .eq("autopilot_enabled", true)
    .eq("platform", "espn");
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const results: Array<{ leagueId: string; status: string; detail?: string }> = [];

  for (const league of leagues ?? []) {
    try {
      const entitled = await hasActiveAutopilot(league.user_id);
      if (!entitled) {
        results.push({ leagueId: league.id, status: "skipped_not_entitled" });
        continue;
      }

      const auth = {
        espnS2: decryptSecret(league.espn_s2_encrypted),
        swid: decryptSecret(league.espn_swid_encrypted),
      };
      const { detailed, lineupDecisions, waiverDecisions } = await computeTeamDecisions({
        admin,
        leagueRowId: league.id,
        settingsSyncedAt: league.settings_synced_at,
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

      // Confirmed via a real captured mTransactions2 response (the
      // league's own "Transaction Counter" page): acquisitionLimit is the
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
        if (isFaab) {
          // No real FAAB claim request has ever been captured/confirmed
          // here (see lib/espn/write.ts's postEspnWaiverTransaction
          // comment) — guessing a bid amount to spend a real budget is the
          // wrong place to break this project's real-capture-only rule.
          await logEspnAction({
            userId: league.user_id,
            actor: "autopilot",
            leagueId: league.id,
            espnLeagueId: league.espn_league_id,
            espnTeamId: league.espn_team_id,
            action: "autopilot_waiver_advisory",
            requestPayload: { ...decision },
            resultStatus: "success",
            responsePayload: { note: "FAAB league — no bid amount modeled, needs manual review." },
          });
          continue;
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
              : // isFaab already `continue`s above before reaching here, so this
                // is always the confirmed rotating-priority (bidAmount: null) case.
                await postEspnWaiverTransaction(
                  league.espn_league_id,
                  Number(league.season),
                  league.espn_team_id,
                  detailed.scoringPeriodId,
                  decision.addEspnPlayerId,
                  decision.dropEspnPlayerId,
                  null,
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
            requestPayload: { ...decision },
            resultStatus: "success",
            responsePayload: result,
          });
          waiversExecuted++;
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

      results.push({
        leagueId: league.id,
        status: `swept_lineup_${executed}_of_${lineupDecisions.length}_waivers_${waiversExecuted}_of_${waiverDecisions.length}`,
      });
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
      results.push({ leagueId: league.id, status: "error", detail: message });
    }
  }

  return NextResponse.json({ sweptLeagues: results.length, results });
}

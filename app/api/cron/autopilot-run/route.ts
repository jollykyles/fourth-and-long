import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { getEspnTeamRosterDetailed } from "@/lib/espn/client";
import { syncLeagueSettingsIfStale } from "@/lib/espn/syncLeagueSettings";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";
import { logEspnAction } from "@/lib/audit/logEspnAction";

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

// Scaffold only, deliberately — this sweeps every autopilot_enabled league,
// re-checks entitlement, and pulls a fresh roster (wiring the actor:
// "autopilot" audit path end to end for real), but stops short of making
// any actual decision or ESPN write. That's Phase 2 (lineup) and Phase 3
// (waivers) on top of this, kept separate so the scheduling/auth/audit
// plumbing can be proven safe before anything with real write access to a
// user's roster lands on it.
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
      const detailed = await getEspnTeamRosterDetailed(
        league.espn_league_id,
        Number(league.season),
        league.espn_team_id,
        auth
      );

      await syncLeagueSettingsIfStale(admin, league.id, league.settings_synced_at, detailed.settings);

      // No decision engine yet (Phase 2/3) — this proves the sweep can
      // reach and read a real roster under the "autopilot" actor, the
      // actual gap this phase exists to close. request/response payloads
      // stay minimal (counts, not full roster dumps) since nothing was
      // decided or changed.
      await logEspnAction({
        userId: league.user_id,
        actor: "autopilot",
        leagueId: league.id,
        espnLeagueId: league.espn_league_id,
        espnTeamId: league.espn_team_id,
        action: "autopilot_sweep",
        requestPayload: { scoringPeriodId: detailed.scoringPeriodId },
        resultStatus: "success",
        responsePayload: {
          playerCount: detailed.players.length,
          emptyStarterSlots: detailed.emptyStarterSlots.length,
          note: "scaffold only — no decision engine wired up yet",
        },
      });

      results.push({ leagueId: league.id, status: "swept" });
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

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { alertAdmin } from "@/lib/notifications/alertAdmin";
import { executeAutopilotForLeague } from "@/lib/autopilot/executeAutopilotForLeague";
import { withRetry } from "@/lib/supabase/withRetry";

// Vercel's default function timeout (10s on Hobby) is well under what a
// sweep like this can take once a league count grows — 60 is the
// Hobby-plan ceiling. This route no longer runs refreshDecisionInputs
// itself (moved to app/api/cron/autopilot-decide/route.ts, see that
// file's comment on why decide is the phase that actually needs fresh
// signals) so it has more of that budget to spend on the execute sweep
// itself than it used to.
export const maxDuration = 60;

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
// EXECUTES whatever app/api/cron/autopilot-decide/route.ts already decided
// and queued into autopilot_pending_decisions (typically ~2 hours earlier
// — see decideAutopilotForLeague.ts's DECIDE_HOLD_HOURS). Waiver claims
// auto-execute for both rotating-priority and FAAB leagues — a FAAB
// claim's bid amount is sized by lib/autopilot/faabBid.ts, using the
// league's own leagues.faab_bid_aggressiveness setting, and only proceeds
// when the remaining budget is actually known (falls back to an advisory
// log entry otherwise — see executeAutopilotForLeague.ts's FAAB branch).
//
// This route keeps the one Vercel-native cron slot (vercel.json's
// `0 12 * * *`) it always owned — only what it calls per league changed,
// from the old single-phase runAutopilotForLeague to this execute-only
// half of the decide/hold/review/execute split.
//
// hasActiveAutopilot now checks real Stripe-backed subscriptions rows
// (see that file's own comment) — a league only reaches the ESPN fetch
// below once its owner has actually paid (or has an admin grant).
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const admin = createAdminClient();
    // Wrapped in withRetry, 2026-09-13: a real production alert ("Gateway
    // Timeout") showed this single-shot select can hit a transient
    // upstream Supabase blip and fail the whole run — same failure class
    // withRetry already exists for (see its own comment), just surfacing
    // here as a resolved {error} instead of a thrown exception, so it's
    // rethrown to fit that helper's shape.
    const { data: leagues } = await withRetry(async () => {
      const result = await admin.from("leagues").select("*").eq("autopilot_enabled", true).eq("platform", "espn");
      if (result.error) throw new Error(`Couldn't load autopilot leagues: ${result.error.message}`);
      return result;
    });

    const results = [];
    for (const league of leagues ?? []) {
      results.push(await executeAutopilotForLeague(league, admin));
    }

    return NextResponse.json({ sweptLeagues: results.length, results });
  } catch (err) {
    await alertAdmin("autopilot-run", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error." }, { status: 500 });
  }
}

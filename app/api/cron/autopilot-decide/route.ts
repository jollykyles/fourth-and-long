import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { alertAdmin } from "@/lib/notifications/alertAdmin";
import { decideAutopilotForLeague } from "@/lib/autopilot/decideAutopilotForLeague";
import { refreshDecisionInputs } from "@/lib/autopilot/refreshDecisionInputs";
import { withRetry } from "@/lib/supabase/withRetry";

// Same reasoning as autopilot-run/route.ts's own maxDuration comment —
// syncing the ~12k-player cache alone took ~11s in testing, before
// signals/recommendations/the per-league decide sweep even start.
export const maxDuration = 60;

// Same dual auth acceptance as autopilot-run/route.ts — this route is
// fired by a GitHub Actions workflow (.github/workflows/autopilot-decide.yml,
// `x-cron-secret`) rather than Vercel's native scheduler, since the Hobby
// plan only has the one native cron slot (already spent on autopilot-run's
// `0 12 * * *`). Still accepts a Bearer token too, matching every other
// cron route, so a manual curl/gh workflow run trigger during testing
// works identically either way.
function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

// Sweeps every autopilot_enabled league, re-checks entitlement, and
// DECIDES via lib/autopilot/computeTeamDecisions.ts — the same computation
// app/api/leagues/[id]/suggestions/route.ts uses to show free,
// non-executing suggestions to every connected ESPN league — queuing each
// real decision into autopilot_pending_decisions instead of executing it.
// app/api/cron/autopilot-run/route.ts (2 hours later, per
// decideAutopilotForLeague.ts's DECIDE_HOLD_HOURS) is what actually acts on
// what this queues. See the "Protected players + a real decide/hold/
// review/execute window" plan for the full design and why the gap exists.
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

    await refreshDecisionInputs("autopilot-decide");

    const results = [];
    for (const league of leagues ?? []) {
      results.push(await decideAutopilotForLeague(league, admin));
    }

    return NextResponse.json({ decidedLeagues: results.length, results });
  } catch (err) {
    await alertAdmin("autopilot-decide", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error." }, { status: 500 });
  }
}

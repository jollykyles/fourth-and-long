import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { alertAdmin } from "@/lib/notifications/alertAdmin";
import { decideAutopilotForLeague } from "@/lib/autopilot/decideAutopilotForLeague";
import { executeAutopilotForLeague } from "@/lib/autopilot/executeAutopilotForLeague";
import { refreshDecisionInputs } from "@/lib/autopilot/refreshDecisionInputs";
import { withRetry } from "@/lib/supabase/withRetry";

export const maxDuration = 60;

// Real gap found in a general audit, 2026-09-02: the once-daily decide
// (~6am ET) / execute (~8am ET) cycle was the ONLY time Auto-Pilot ever
// touched a lineup. Official inactives lists post roughly 90 minutes
// before kickoff — for the 1pm ET Sunday slate, that's well after 8am,
// meaning a player who goes from questionable to a confirmed OUT between
// the morning run and kickoff sat started through the whole game, with no
// mechanism to catch it. This route is the fix: an hourly, lineup-only
// safety pass on real game days, re-checking with FRESH signals and
// executing immediately (no 2-hour review window — there's no time left
// for one this close to kickoff, and the whole point is urgency).
//
// Deliberately narrow in scope compared to the full daily decide/execute
// pair:
//   - Lineup only (computeWaivers: false on decideAutopilotForLeague) —
//     waivers aren't time-critical the same way, and don't need re-running
//     hourly.
//   - Decides and executes in the same request, scoped via
//     onlyPendingIds to exactly the rows THIS decide call just queued
//     (never a blanket "ignore the hold window" — see
//     executeAutopilotForLeague.ts's own comment on the real live
//     incident that shape caused: it used to also force-execute any
//     OTHER still-pending decision for the league, including a soft
//     "sit" verdict swap the separate daily decide had queued hours
//     earlier specifically to sit in a real, cancellable review window —
//     firing it early, over a user's own manual correction made during
//     that exact window), AND restricts the swap trigger to hard,
//     factual signals only (urgentLineupOnly: true on
//     decideAutopilotForLeague — OUT/INJURY_RESERVE/cannot-play/bye,
//     never the softer "sit" verdict or a marginal projection edge).
//     Both restrictions exist for the same reason: this pass has no
//     review window of its own, so it can only safely act on triggers
//     nobody would rationally want overridden — a judgment-call swap
//     could otherwise silently re-execute something a user explicitly
//     cancelled during an earlier review window, since the decision logic
//     has no memory of past cancellations and just re-evaluates current
//     roster state fresh every time. A healthy starter whose situation
//     hasn't changed generates zero new decisions each run — this is a
//     quiet no-op the overwhelming majority of the time.
//
// refreshWeeklySignals/generateWeeklyRecommendations are keyed by
// (signal_hash, news_fingerprint) — a signal that hasn't changed since the
// last run this week is a cache hit, not a fresh Claude call, so running
// this hourly is cheap in steady state and only costs real money exactly
// when something genuinely changed, which is the whole point.
function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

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
    // rethrown to fit that helper's shape. Especially worth guarding here
    // since this is the hourly urgent-swap safety net with no review
    // window — a single missed run here is exactly the gap it exists to
    // close.
    const { data: leagues } = await withRetry(async () => {
      const result = await admin.from("leagues").select("*").eq("autopilot_enabled", true).eq("platform", "espn");
      if (result.error) throw new Error(`Couldn't load autopilot leagues: ${result.error.message}`);
      return result;
    });

    await refreshDecisionInputs("autopilot-lineup-recheck");

    const results = [];
    for (const league of leagues ?? []) {
      const decideResult = await decideAutopilotForLeague(league, admin, {
        computeWaivers: false,
        holdHours: 0,
        urgentLineupOnly: true,
      });
      if (decideResult.status === "error" || decideResult.status === "skipped_not_entitled") {
        results.push(decideResult);
        continue;
      }
      results.push(await executeAutopilotForLeague(league, admin, { onlyPendingIds: decideResult.decidedPendingIds ?? [] }));
    }

    return NextResponse.json({ checkedLeagues: results.length, results });
  } catch (err) {
    await alertAdmin("autopilot-lineup-recheck", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error." }, { status: 500 });
  }
}

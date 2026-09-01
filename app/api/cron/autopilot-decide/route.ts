import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { alertAdmin } from "@/lib/notifications/alertAdmin";
import { decideAutopilotForLeague } from "@/lib/autopilot/decideAutopilotForLeague";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";
import { syncPlayers } from "@/lib/players/sync";
import { refreshWeeklySignals } from "@/lib/signals/refresh";
import { generateWeeklyRecommendations } from "@/lib/recommendations/generate";

// Same reasoning as autopilot-run/route.ts's own maxDuration comment —
// syncing the ~12k-player cache alone took ~11s in testing, before
// signals/recommendations/the per-league decide sweep even start.
export const maxDuration = 60;

// Feeds the decision engines' "verdict" trigger (lib/autopilot/
// lineupDecisions.ts's sit/start check) and every other signal
// computeTeamDecisions.ts reads. Lives on THIS route rather than
// autopilot-run/route.ts (which used to own it, back when decide and
// execute were one combined pass) because decide is the phase that
// actually computes lineup/waiver decisions from these signals —
// execute now just replays whatever decide already decided, using a
// cheap live roster/settings fetch, not a fresh signals pass. Keeping
// refresh here means a decision made today always reflects today's
// injury reports and usage stats, not whatever was fresh ~24h ago at the
// last time this ran.
//
// Chained here (direct function calls, not a self-fetch — see
// lib/recommendations/generate.ts's comment on why) so the whole pipeline
// runs inside one cron slot, in the right order, every day this route
// fires. Best-effort: a failure in any one step must never abort the
// actual decide sweep below it, which is why each is caught independently
// rather than let to throw.
//
// generateWeeklyRecommendations now covers every fantasy-relevant player
// with a resolved espn_player_id (lib/players/syncEspnIdentity.ts), not
// just this run's Auto-Pilot rosters — that identity mapping is kept
// fresh by app/api/cron/refresh-player-intelligence/route.ts, deliberately
// NOT re-synced here too (it took ~16s in testing; this route's own
// budget is already tight without adding it).
async function refreshDecisionInputs(): Promise<void> {
  let nflState;
  try {
    nflState = await getNflState();
  } catch (err) {
    console.error("autopilot-decide: couldn't resolve current NFL week", err);
    return;
  }

  try {
    await syncPlayers();
  } catch (err) {
    console.error("autopilot-decide: players sync failed", err);
  }

  const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];
  // Mirrors lib/signals/closeCallFlags.ts's own choice: nothing meaningful
  // to refresh outside an active preseason/regular-season week.
  if (seasonType !== "PRE" && seasonType !== "REG") return;

  try {
    await refreshWeeklySignals({
      seasonYear: Number(nflState.season),
      seasonType,
      week: nflState.week,
      // Real target/red-zone-usage stats (lib/signals/usageStats.ts) —
      // the SAME Sportradar env vars preseasonStats.ts already uses for
      // its own, separate schedule/statistics endpoint family (confirmed
      // live: unlike the injuries product, this trial key does have real
      // access to it). Genuinely optional here: refreshWeeklySignals
      // degrades gracefully to skipping usage stats if either is unset.
      sportradarApiKey: process.env.SPORTRADAR_API_KEY,
      sportradarAccessLevel: process.env.SPORTRADAR_ACCESS_LEVEL as "trial" | "production" | undefined,
    });
  } catch (err) {
    console.error("autopilot-decide: signals refresh failed", err);
  }

  try {
    await generateWeeklyRecommendations({ season: nflState.season, week: nflState.week, seasonType });
  } catch (err) {
    console.error("autopilot-decide: recommendation generation failed", err);
  }
}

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
    const { data: leagues, error } = await admin
      .from("leagues")
      .select("*")
      .eq("autopilot_enabled", true)
      .eq("platform", "espn");
    if (error) throw new Error(`Couldn't load autopilot leagues: ${error.message}`);

    await refreshDecisionInputs();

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

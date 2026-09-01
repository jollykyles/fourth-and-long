import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runAutopilotForLeague } from "@/lib/autopilot/runAutopilotForLeague";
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
// lineupDecisions.ts's sit/start check). Confirmed via a real production
// check: this never had a schedule anywhere before vercel.json — the
// recommendations table had been empty in production the whole time,
// meaning the "sit" trigger had never once fired live. Chained here
// (direct function calls, not a self-fetch — see lib/recommendations/
// generate.ts's comment on why) so the whole pipeline runs inside the one
// cron slot this project already has, in the right order, every day this
// route fires. Best-effort: a failure in any one step must never abort the
// actual autopilot sweep below it, which is why each is caught
// independently rather than let to throw.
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
    console.error("autopilot-run: signals refresh failed", err);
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
// claims auto-execute for both rotating-priority and FAAB leagues — a
// FAAB claim's bid amount is sized by lib/autopilot/faabBid.ts, using the
// league's own leagues.faab_bid_aggressiveness setting, and only proceeds
// when the remaining budget is actually known (falls back to an advisory
// log entry otherwise — see the FAAB branch below).
//
// hasActiveAutopilot now checks real Stripe-backed subscriptions rows
// (see that file's own comment) — a league only reaches the ESPN fetch
// below once its owner has actually paid (or has an admin grant).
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

  await refreshDecisionInputs();

  const results = [];
  for (const league of leagues ?? []) {
    results.push(await runAutopilotForLeague(league, admin));
  }

  return NextResponse.json({ sweptLeagues: results.length, results });
}

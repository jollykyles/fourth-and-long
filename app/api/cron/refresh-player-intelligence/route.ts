import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { syncEspnIdentity } from "@/lib/players/syncEspnIdentity";
import { generateWeeklyRecommendations } from "@/lib/recommendations/generate";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";

// Deliberately its own route, its own maxDuration budget, NOT folded into
// app/api/cron/autopilot-run/route.ts — that route is already documented
// as running close to its 60s ceiling at much smaller scale, and
// syncEspnIdentity alone took ~16s in testing. Vercel's Hobby plan only
// allows once-daily native cron (see vercel.json), so real intraday
// frequency — the actual point of this route existing separately — comes
// from an external scheduler (a free service like cron-job.org, or a
// scheduled GitHub Action) hitting this with the same x-cron-secret/
// Authorization: Bearer $CRON_SECRET pattern autopilot-run already
// accepts, not from Vercel's own scheduler.
export const maxDuration = 60;

function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

// Keeps players.espn_player_id fresh (new players, trades, roster moves —
// see lib/players/syncEspnIdentity.ts) and then regrades every
// fantasy-relevant player against current signals/news (see
// lib/recommendations/generate.ts). Both are best-effort/independent: a
// failure syncing identity shouldn't block regrading whatever mapping
// already exists, and vice versa.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const admin = createAdminClient();

  let identitySync: Awaited<ReturnType<typeof syncEspnIdentity>> | { error: string };
  try {
    identitySync = await syncEspnIdentity(admin, new Date().getFullYear());
  } catch (err) {
    identitySync = { error: err instanceof Error ? err.message : "Identity sync failed." };
  }

  let recommendations: Awaited<ReturnType<typeof generateWeeklyRecommendations>> | { error: string };
  try {
    const nflState = await getNflState();
    const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];
    recommendations = await generateWeeklyRecommendations({ season: nflState.season, week: nflState.week, seasonType });
  } catch (err) {
    recommendations = { error: err instanceof Error ? err.message : "Recommendation generation failed." };
  }

  return NextResponse.json({ identitySync, recommendations });
}

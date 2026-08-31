import { NextResponse } from "next/server";
import { generateWeeklyRecommendations } from "@/lib/recommendations/generate";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";

// Deliberately its own route, its own maxDuration budget, NOT folded into
// app/api/cron/autopilot-run/route.ts — that route is already documented
// as running close to its 60s ceiling at much smaller scale. Also
// deliberately separate from app/api/cron/sync-espn-identity/route.ts —
// a real test run combining both in one route hit Vercel's 60s Hobby
// ceiling outright (a confirmed 504, not a guess): identity sync alone
// took ~16s and this route's own Claude-generation loop alone took ~57s
// at the original NEW_CALL_CAP, leaving no room to run both in one
// invocation. Vercel's Hobby plan only allows once-daily native cron
// (see vercel.json), so real intraday frequency comes from an external
// scheduler (see .github/workflows/refresh-player-intelligence.yml)
// hitting this with the same x-cron-secret/Authorization: Bearer
// $CRON_SECRET pattern autopilot-run already accepts.
export const maxDuration = 60;

function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

// Regrades every fantasy-relevant player with a resolved espn_player_id
// against current signals/news (see lib/recommendations/generate.ts).
// Reads whatever identity mapping sync-espn-identity/route.ts most
// recently wrote — doesn't sync it itself (see this file's own comment
// on why that got split out).
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const nflState = await getNflState();
    const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];
    const result = await generateWeeklyRecommendations({ season: nflState.season, week: nflState.week, seasonType });
    return NextResponse.json({ result });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Recommendation generation failed." }, { status: 500 });
  }
}

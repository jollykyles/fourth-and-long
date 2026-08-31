import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { syncEspnIdentity } from "@/lib/players/syncEspnIdentity";

// Split out from app/api/cron/refresh-player-intelligence/route.ts — see
// that file's comment for why: combining both in one route hit Vercel's
// 60s Hobby ceiling outright (a confirmed 504), not just in theory.
export const maxDuration = 60;

function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

// Keeps players.espn_player_id fresh (new players, trades, roster moves —
// see lib/players/syncEspnIdentity.ts). refresh-player-intelligence/
// route.ts reads whatever this most recently wrote; it doesn't run this
// itself.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const result = await syncEspnIdentity(createAdminClient(), new Date().getFullYear());
    return NextResponse.json({ result });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Identity sync failed." }, { status: 500 });
  }
}

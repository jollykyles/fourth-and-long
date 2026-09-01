import { NextResponse } from "next/server";
import { refreshWeeklySignals } from "@/lib/signals/refresh";

// Manual-trigger-only — not wired to any scheduler (no GitHub Action/
// vercel.json entry references it). app/api/cron/autopilot-run/route.ts
// already chains refreshWeeklySignals into its own daily sweep; this
// exists as a standalone way to force a refresh on demand. Pulls the
// current ESPN injury report (lib/espn/injuries.ts) + nflverse snap trend
// + Sportradar usage stats for one NFL week and writes
// player_weekly_signals. Gated by CRON_SECRET, same as /api/players/sync.
export async function POST(req: Request) {
  const secret = req.headers.get("x-cron-secret");
  if (!secret || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const seasonYear = body.seasonYear ?? new Date().getFullYear();
  const seasonType = body.seasonType ?? "REG";
  const week = body.week;
  if (!week) {
    return NextResponse.json({ error: "week is required." }, { status: 400 });
  }

  try {
    const result = await refreshWeeklySignals({
      seasonYear,
      seasonType,
      week,
      sportradarApiKey: process.env.SPORTRADAR_API_KEY,
      sportradarAccessLevel: process.env.SPORTRADAR_ACCESS_LEVEL as "trial" | "production" | undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Refresh failed." },
      { status: 500 }
    );
  }
}

import { NextResponse } from "next/server";
import { refreshWeeklySignals } from "@/lib/signals/refresh";

// Cron-only. Pulls the current Sportradar injury/practice report + nflverse
// snap trend for one NFL week and writes player_weekly_signals. Meant to run
// Wed/Thu/Fri (matching when practice reports post) — see lib/signals/refresh.ts
// for how repeated runs accumulate the day-by-day practice trend instead of
// overwriting it. Gated by CRON_SECRET, same as /api/players/sync.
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

  const apiKey = process.env.SPORTRADAR_API_KEY;
  const accessLevel = process.env.SPORTRADAR_ACCESS_LEVEL as "trial" | "production" | undefined;
  if (!apiKey || !accessLevel) {
    return NextResponse.json({ error: "Sportradar env vars not configured." }, { status: 500 });
  }

  try {
    const result = await refreshWeeklySignals({
      seasonYear,
      seasonType,
      week,
      sportradarApiKey: apiKey,
      sportradarAccessLevel: accessLevel,
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Refresh failed." },
      { status: 500 }
    );
  }
}

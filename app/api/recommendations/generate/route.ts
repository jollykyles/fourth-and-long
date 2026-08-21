import { NextResponse } from "next/server";
import { generateWeeklyRecommendations } from "@/lib/recommendations/generate";

// Cron-only batch pass — see lib/recommendations/generate.ts for the actual
// logic (also called directly by app/api/cron/autopilot-run/route.ts, which
// is why this route is now a thin wrapper rather than owning the logic
// itself). Gated by CRON_SECRET, same as /api/players/sync and
// /api/signals/refresh.
export async function POST(req: Request) {
  const secret = req.headers.get("x-cron-secret");
  if (!secret || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const season = body.season ? String(body.season) : undefined;
  const week = body.week;
  const seasonType = body.seasonType ? String(body.seasonType) : "REG";
  if (!season || !week) {
    return NextResponse.json({ error: "season and week are required." }, { status: 400 });
  }

  try {
    const result = await generateWeeklyRecommendations({ season, week, seasonType });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't generate recommendations." },
      { status: 500 }
    );
  }
}

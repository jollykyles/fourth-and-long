import { NextResponse } from "next/server";
import { refreshPreseasonStats } from "@/lib/signals/preseasonStats";

// Cron-only, same CRON_SECRET pattern as /api/signals/refresh. Meant to run
// once or twice a week during preseason (new completed games arrive in
// batches, not continuously) — cheap to re-run any time since it's fully
// idempotent.
export async function POST(req: Request) {
  const secret = req.headers.get("x-cron-secret");
  if (!secret || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const seasonYear = body.seasonYear ?? new Date().getFullYear();

  const apiKey = process.env.SPORTRADAR_API_KEY;
  const accessLevel = process.env.SPORTRADAR_ACCESS_LEVEL as "trial" | "production" | undefined;
  if (!apiKey || !accessLevel) {
    return NextResponse.json({ error: "Sportradar env vars not configured." }, { status: 500 });
  }

  try {
    const result = await refreshPreseasonStats({ apiKey, accessLevel, seasonYear });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Refresh failed." },
      { status: 500 }
    );
  }
}

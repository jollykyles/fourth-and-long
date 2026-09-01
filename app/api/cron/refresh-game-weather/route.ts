import { NextResponse } from "next/server";
import { refreshGameWeather } from "@/lib/signals/refreshGameWeather";

// 32 venue lookups + up to ~16 forecast calls, bounded concurrency 8 —
// same margin reasoning as refresh-depth-charts/route.ts.
export const maxDuration = 45;

function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

// Chained into the same hourly game-day GitHub Action as refresh-odds —
// forecast accuracy improves the closer to kickoff, same reasoning that
// already drives the odds refresh cadence (see .github/workflows/
// refresh-odds.yml).
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const result = await refreshGameWeather();
    return NextResponse.json({ result });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Weather refresh failed." }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { computeStashCandidates } from "@/lib/stash/computeStashCandidates";

// Deliberately its own route/step, run AFTER refresh-player-intelligence
// in the same workflow (see .github/workflows/refresh-player-intelligence.yml)
// — this reads the recommendations table that step just refreshed, so
// running it first would mean assessing stash-worthiness off yesterday's
// reasoning. Small, cheap pass: real candidate count confirmed live,
// 2026-10-09, in the single digits, each a short Claude call reusing
// already-generated reasoning rather than new raw-data fetches, nowhere
// close to the 60s ceiling the heavier recommendation-generation step
// already has to watch for.
export const maxDuration = 30;

function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const result = await computeStashCandidates();
    return NextResponse.json({ result });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Stash candidate refresh failed." }, { status: 500 });
  }
}

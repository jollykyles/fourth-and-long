import { NextResponse } from "next/server";
import { refreshDepthCharts } from "@/lib/signals/refreshDepthCharts";

// 32 sequential-ish HTTP calls (bounded concurrency 8, see
// lib/signals/refreshDepthCharts.ts) against a public, unauthenticated
// host — real timing not yet measured at this exact concurrency, so kept
// well under Vercel's Hobby 60s ceiling with margin rather than assumed.
export const maxDuration = 45;

function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

// Depth-chart moves (a new starter, a promoted backup) are far slower-
// moving than daily injury status — chained into the same GitHub Action
// as refresh-player-intelligence (4x/day) rather than given its own
// separate schedule, reusing that existing infra.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const result = await refreshDepthCharts();
    return NextResponse.json({ result });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Depth chart refresh failed." }, { status: 500 });
  }
}

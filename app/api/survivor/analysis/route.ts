import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireSurvivorAccess } from "@/lib/auth/requireSurvivorAccess";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";
import { computeWeeklySurvivorAnalysis } from "@/lib/survivor/computeWeeklyAnalysis";

// On-demand, not a cron — this is a once-a-week, single-small-group tool,
// not a 24/7 execution system, so "click refresh, wait a few seconds" is
// the right fit rather than new scheduled infrastructure. GET returns
// whatever's already cached (instant); POST re-runs the real pipeline
// live and returns the fresh result.
export async function GET(req: Request) {
  const access = await requireSurvivorAccess(req);
  if (access === "not_signed_in") return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  if (access === "not_approved") return NextResponse.json({ error: "Not approved for survivor access." }, { status: 403 });

  const admin = createAdminClient();
  const nflState = await getNflState();
  const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];

  const { data, error } = await admin
    .from("survivor_game_analysis")
    .select("*")
    .eq("season", nflState.season)
    .eq("season_type", seasonType)
    .eq("week", nflState.week)
    .order("generated_at", { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ season: nflState.season, week: nflState.week, games: data ?? [] });
}

// maxDuration: real ESPN/Odds/news fetches + one Claude call per game for
// a full ~16-game week, run sequentially inside computeWeeklySurvivorAnalysis
// — comfortably needs more than Vercel's 10s Hobby default.
export const maxDuration = 60;

export async function POST(req: Request) {
  const access = await requireSurvivorAccess(req);
  if (access === "not_signed_in") return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  if (access === "not_approved") return NextResponse.json({ error: "Not approved for survivor access." }, { status: 403 });

  try {
    const summary = await computeWeeklySurvivorAnalysis();
    return NextResponse.json(summary);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't generate analysis." }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireSurvivorAccess } from "@/lib/auth/requireSurvivorAccess";
import { getNflState } from "@/lib/sleeper/client";
import { computeSeasonGrid } from "@/lib/survivor/computeSeasonGrid";

// Mirrors app/api/survivor/analysis/route.ts's GET-cached/POST-refresh
// shape — on-demand, not a cron, same reasoning (schedule/team-strength
// data barely changes minute to minute, so there's no real freshness case
// for background scheduling here).
export async function GET(req: Request) {
  const access = await requireSurvivorAccess(req);
  if (access === "not_signed_in") return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  if (access === "not_approved") return NextResponse.json({ error: "Not approved for survivor access." }, { status: 403 });

  const admin = createAdminClient();
  const nflState = await getNflState();
  const { data, error } = await admin.from("survivor_season_grid").select("*").eq("season", nflState.season).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ season: nflState.season, currentWeek: nflState.week, seasonGrid: data ?? null });
}

export const maxDuration = 60;

interface RefreshBody {
  entryLabel: string;
  usedTeams: string[];
}

function isRefreshBody(body: unknown): body is RefreshBody {
  const b = body as Record<string, unknown>;
  return typeof body === "object" && body !== null && typeof b.entryLabel === "string" && Array.isArray(b.usedTeams);
}

export async function POST(req: Request) {
  const access = await requireSurvivorAccess(req);
  if (access === "not_signed_in") return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  if (access === "not_approved") return NextResponse.json({ error: "Not approved for survivor access." }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isRefreshBody(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  try {
    const result = await computeSeasonGrid(
      body.entryLabel,
      body.usedTeams.filter((t): t is string => typeof t === "string")
    );
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't generate season outlook." }, { status: 500 });
  }
}

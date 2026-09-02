import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireSurvivorAccess } from "@/lib/auth/requireSurvivorAccess";
import { getNflState } from "@/lib/sleeper/client";

export async function GET(req: Request) {
  const access = await requireSurvivorAccess(req);
  if (access === "not_signed_in") return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  if (access === "not_approved") return NextResponse.json({ error: "Not approved for survivor access." }, { status: 403 });

  const admin = createAdminClient();
  const nflState = await getNflState();
  const { data, error } = await admin
    .from("survivor_picks")
    .select("*")
    .eq("user_id", access.userId)
    .eq("season", nflState.season)
    .order("week", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ picks: data ?? [] });
}

interface MakePickBody {
  week: number;
  team: string;
}

function isMakePickBody(body: unknown): body is MakePickBody {
  return (
    typeof body === "object" &&
    body !== null &&
    typeof (body as Record<string, unknown>).week === "number" &&
    typeof (body as Record<string, unknown>).team === "string"
  );
}

// Real, permanent record — no delete/update-in-place endpoint on purpose;
// a wrong pick is a real mistake to live with, same evidentiary spirit as
// audit_log elsewhere in this codebase, just for a much lower-stakes game.
// Blocks re-picking an already-used team (this season), server-side, not
// just a UI-level disable — the whole point of a survivor pool is that
// rule being real.
export async function POST(req: Request) {
  const access = await requireSurvivorAccess(req);
  if (access === "not_signed_in") return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  if (access === "not_approved") return NextResponse.json({ error: "Not approved for survivor access." }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isMakePickBody(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  const admin = createAdminClient();
  const nflState = await getNflState();

  const { data: existingPicks } = await admin.from("survivor_picks").select("team").eq("user_id", access.userId).eq("season", nflState.season);
  if ((existingPicks ?? []).some((p) => p.team === body.team)) {
    return NextResponse.json({ error: `${body.team} has already been picked this season.` }, { status: 409 });
  }

  const { data, error } = await admin
    .from("survivor_picks")
    .insert({ user_id: access.userId, season: nflState.season, week: body.week, team: body.team })
    .select("*")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ pick: data });
}

interface UpdateResultBody {
  pickId: string;
  result: "win" | "loss" | "tie";
}

function isUpdateResultBody(body: unknown): body is UpdateResultBody {
  const b = body as Record<string, unknown>;
  return typeof body === "object" && body !== null && typeof b.pickId === "string" && ["win", "loss", "tie"].includes(b.result as string);
}

// Manual result marking (v1 scope cut — no live score-polling yet).
export async function PATCH(req: Request) {
  const access = await requireSurvivorAccess(req);
  if (access === "not_signed_in") return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  if (access === "not_approved") return NextResponse.json({ error: "Not approved for survivor access." }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isUpdateResultBody(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("survivor_picks")
    .update({ result: body.result })
    .eq("id", body.pickId)
    .eq("user_id", access.userId)
    .select("*")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Pick not found." }, { status: 404 });

  return NextResponse.json({ pick: data });
}

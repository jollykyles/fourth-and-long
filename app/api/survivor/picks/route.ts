import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireSurvivorAccess } from "@/lib/auth/requireSurvivorAccess";
import { getNflState } from "@/lib/sleeper/client";

// Returns every entry's picks for this user this season — the client
// (app/survivor/page.tsx) groups by entry_label itself, since it also
// needs the full distinct set of entry labels (including ones with zero
// picks yet) to drive the entry selector.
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
  entryLabel: string;
}

function isMakePickBody(body: unknown): body is MakePickBody {
  const b = body as Record<string, unknown>;
  return typeof body === "object" && body !== null && typeof b.week === "number" && typeof b.team === "string" && typeof b.entryLabel === "string";
}

// Blocks re-picking a team already used BY THIS ENTRY (this season),
// server-side, not just a UI-level disable — the whole point of a
// survivor pool is that rule being real. Scoped by entry_label, not just
// user_id: the founder runs multiple parallel entries with fully
// independent used-team lists (confirmed via their real pool's own
// spreadsheet — the same team can legitimately appear as one entry's week
// 3 pick and a different entry's week 7 pick).
export async function POST(req: Request) {
  const access = await requireSurvivorAccess(req);
  if (access === "not_signed_in") return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  if (access === "not_approved") return NextResponse.json({ error: "Not approved for survivor access." }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isMakePickBody(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  const admin = createAdminClient();
  const nflState = await getNflState();

  const { data: existingPicks } = await admin
    .from("survivor_picks")
    .select("team")
    .eq("user_id", access.userId)
    .eq("entry_label", body.entryLabel)
    .eq("season", nflState.season);
  if ((existingPicks ?? []).some((p) => p.team === body.team)) {
    return NextResponse.json({ error: `${body.team} has already been picked by ${body.entryLabel} this season.` }, { status: 409 });
  }

  const { data, error } = await admin
    .from("survivor_picks")
    .insert({ user_id: access.userId, season: nflState.season, week: body.week, team: body.team, entry_label: body.entryLabel })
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

interface DeletePickBody {
  pickId: string;
}

function isDeletePickBody(body: unknown): body is DeletePickBody {
  return typeof body === "object" && body !== null && typeof (body as Record<string, unknown>).pickId === "string";
}

// Real "reset if needed" escape hatch — a hard delete, not a status flag,
// so the team genuinely becomes pickable again for this entry regardless
// of what result (if any) was recorded. Ownership-checked the same way
// PATCH already is.
export async function DELETE(req: Request) {
  const access = await requireSurvivorAccess(req);
  if (access === "not_signed_in") return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  if (access === "not_approved") return NextResponse.json({ error: "Not approved for survivor access." }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isDeletePickBody(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("survivor_picks")
    .delete()
    .eq("id", body.pickId)
    .eq("user_id", access.userId)
    .select("id")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Pick not found." }, { status: 404 });

  return NextResponse.json({ ok: true });
}

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";

// A standing, per-league preference — not a real Auto-Pilot execute action
// (no ESPN write, no cost), so unlike .../waiver-claim etc. this is free
// for any connected league regardless of entitlement, same "showing/
// letting someone configure their own preference costs nothing" reasoning
// as .../suggestions.
async function loadOwnedLeague(admin: ReturnType<typeof createAdminClient>, id: string, userId: string) {
  const { data: league } = await admin.from("leagues").select("id").eq("id", id).eq("user_id", userId).single();
  return league;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();
  const league = await loadOwnedLeague(admin, id, authed.userId);
  if (!league) return NextResponse.json({ error: "League not found." }, { status: 404 });

  const { data, error } = await admin.from("autopilot_protected_players").select("sleeper_player_id").eq("league_id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ sleeperPlayerIds: (data ?? []).map((r) => r.sleeper_player_id) });
}

interface ProtectRequest {
  sleeperPlayerId: string;
}

function isProtectRequest(body: unknown): body is ProtectRequest {
  return typeof body === "object" && body !== null && typeof (body as Record<string, unknown>).sleeperPlayerId === "string";
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isProtectRequest(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  const admin = createAdminClient();
  const league = await loadOwnedLeague(admin, id, authed.userId);
  if (!league) return NextResponse.json({ error: "League not found." }, { status: 404 });

  const { error } = await admin
    .from("autopilot_protected_players")
    .upsert({ league_id: id, sleeper_player_id: body.sleeperPlayerId }, { onConflict: "league_id,sleeper_player_id" });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isProtectRequest(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  const admin = createAdminClient();
  const league = await loadOwnedLeague(admin, id, authed.userId);
  if (!league) return NextResponse.json({ error: "League not found." }, { status: 404 });

  const { error } = await admin
    .from("autopilot_protected_players")
    .delete()
    .eq("league_id", id)
    .eq("sleeper_player_id", body.sleeperPlayerId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

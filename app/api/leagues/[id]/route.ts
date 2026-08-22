import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// Disconnects a league. RLS ("own leagues") already restricts this to rows
// the signed-in user owns, so no extra user_id filter is needed here.
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const { error } = await supabase.from("leagues").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

// Narrowly scoped to the one setting a user can actually change here —
// not a generic league-settings PATCH, since every other stored field
// (waiver_type, acquisition_budget, ...) is a synced snapshot of ESPN's
// own rules, not something this product lets anyone edit.
interface UpdateLeagueBody {
  faabBidAggressiveness?: "conservative" | "aggressive";
}

function isUpdateLeagueBody(body: unknown): body is UpdateLeagueBody {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  return b.faabBidAggressiveness === undefined || b.faabBidAggressiveness === "conservative" || b.faabBidAggressiveness === "aggressive";
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isUpdateLeagueBody(body)) {
    return NextResponse.json({ error: "Malformed request." }, { status: 400 });
  }
  if (body.faabBidAggressiveness === undefined) {
    return NextResponse.json({ error: "Nothing to update." }, { status: 400 });
  }

  const { error } = await supabase.from("leagues").update({ faab_bid_aggressiveness: body.faabBidAggressiveness }).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

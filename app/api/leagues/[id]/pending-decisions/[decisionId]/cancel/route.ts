import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";

// Cancels one specific queued decision before executeAutopilotForLeague.ts
// gets to it — the actual "override" half of the hold window (see the
// "Protected players + a real decide/hold/review/execute window" plan).
// Only ever flips a `pending` row to `cancelled`; a row that already
// executed (or failed, or was already cancelled) is left alone rather than
// silently succeeding on a no-op, so the caller can tell the difference
// between "cancelled" and "too late."
export async function POST(req: Request, { params }: { params: Promise<{ id: string; decisionId: string }> }) {
  const { id, decisionId } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();
  const { data: league } = await admin.from("leagues").select("id").eq("id", id).eq("user_id", authed.userId).single();
  if (!league) return NextResponse.json({ error: "League not found." }, { status: 404 });

  const { data, error } = await admin
    .from("autopilot_pending_decisions")
    .update({ status: "cancelled" })
    .eq("id", decisionId)
    .eq("league_id", id)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "That decision is no longer pending — it may have already run." }, { status: 409 });

  return NextResponse.json({ ok: true });
}

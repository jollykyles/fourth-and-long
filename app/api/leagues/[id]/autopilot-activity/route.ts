import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";

// Surfaces what Auto-Pilot has actually done for this league — pulled
// straight from audit_log (see supabase/migrations/0013_audit_log.sql),
// the same evidentiary record a support dispute would be checked against,
// filtered to actor:"autopilot" and this league. Existing purely so a user
// can see it's real: it ran, what it looked at, and why it did or didn't
// touch the roster — not a separate tracking mechanism.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();
  // Ownership check first — league_id alone isn't enough to scope this to
  // the caller, since audit_log's RLS policy only protects direct
  // Supabase-client reads, not this admin-client route.
  const { data: league, error: leagueError } = await admin
    .from("leagues")
    .select("id")
    .eq("id", id)
    .eq("user_id", authed.userId)
    .single();
  if (leagueError || !league) {
    return NextResponse.json({ error: "League not found." }, { status: 404 });
  }

  const { data, error } = await admin
    .from("audit_log")
    .select("id, action, result_status, request_payload, response_payload, error_message, created_at")
    .eq("league_id", id)
    .eq("actor", "autopilot")
    .order("created_at", { ascending: false })
    .limit(25);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const entries = (data ?? []).map((row) => ({
    id: row.id,
    action: row.action,
    resultStatus: row.result_status,
    // Only lineup_swap/lineup_fill rows carry a `reason` (see
    // lib/autopilot/lineupDecisions.ts's LineupDecision) — a no-op sweep
    // entry has none, which is itself informative (nothing qualified).
    reason:
      row.request_payload && typeof row.request_payload === "object" && "reason" in row.request_payload
        ? String((row.request_payload as Record<string, unknown>).reason)
        : null,
    decisionCount:
      row.response_payload && typeof row.response_payload === "object" && "decisions" in row.response_payload
        ? Number((row.response_payload as Record<string, unknown>).decisions)
        : null,
    errorMessage: row.error_message,
    createdAt: row.created_at,
  }));

  return NextResponse.json({ entries });
}

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import type { LineupDecision } from "@/lib/autopilot/lineupDecisions";
import type { WaiverDecision } from "@/lib/autopilot/waiverDecisions";

// Human-readable "what" for a queued decision — same phrasing style as
// extension/components/sidebar/AutopilotSummarySection.tsx's live-preview
// `upcoming` list and app/(app)/dashboard/page.tsx's suggestion rows, built
// here instead so both apps render an identical string for a decision
// that's now real (queued in autopilot_pending_decisions), not just a
// preview.
function summarize(kind: string, payload: LineupDecision | WaiverDecision): string {
  if (kind === "waiver_claim") {
    const p = payload as WaiverDecision;
    return `Claim ${p.addName}, drop ${p.dropName}`;
  }
  const p = payload as LineupDecision;
  if (p.kind === "swap") return `Swap in ${p.benchName} for ${p.starterName}`;
  if (p.kind === "fill") return `Start ${p.benchName} in an empty slot`;
  return `Move ${p.benchName} to IR`;
}

// The review half of the decide/hold/review/execute window (see the
// "Protected players + a real decide/hold/review/execute window" plan) —
// today's still-`pending` rows this league's decide pass
// (app/api/cron/autopilot-decide) queued, not yet acted on by execute
// (app/api/cron/autopilot-run). A user who checks in during that window
// sees exactly this: what's about to happen and why, with a real chance
// to cancel a specific one via POST .../[decisionId]/cancel before it
// runs.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();
  const { data: league } = await admin.from("leagues").select("id").eq("id", id).eq("user_id", authed.userId).single();
  if (!league) return NextResponse.json({ error: "League not found." }, { status: 404 });

  const { data, error } = await admin
    .from("autopilot_pending_decisions")
    .select("id, kind, decision_payload, reason, execute_after, created_at")
    .eq("league_id", id)
    .eq("status", "pending")
    .order("created_at", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const decisions = (data ?? []).map((row) => ({
    id: row.id,
    kind: row.kind as string,
    summary: summarize(row.kind, row.decision_payload as LineupDecision | WaiverDecision),
    reason: row.reason,
    executeAfter: row.execute_after,
    createdAt: row.created_at,
  }));

  return NextResponse.json({ decisions });
}

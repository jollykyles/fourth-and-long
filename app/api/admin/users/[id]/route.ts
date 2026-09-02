import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin } from "@/lib/auth/requireAdmin";

interface Body {
  isAdmin?: boolean;
  autopilotAdminGrant?: boolean;
  survivorAccessApproved?: boolean;
}

function isBody(body: unknown): body is Body {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  if (b.isAdmin !== undefined && typeof b.isAdmin !== "boolean") return false;
  if (b.autopilotAdminGrant !== undefined && typeof b.autopilotAdminGrant !== "boolean") return false;
  if (b.survivorAccessApproved !== undefined && typeof b.survivorAccessApproved !== "boolean") return false;
  return b.isAdmin !== undefined || b.autopilotAdminGrant !== undefined || b.survivorAccessApproved !== undefined;
}

// Toggles either flag on profiles — see lib/subscriptions/hasActiveAutopilot.ts
// for how autopilot_admin_grant is consumed, and requireAdmin.ts for
// is_admin. No self-serve path ever reaches this route except through
// another admin's own session, by design.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const adminUser = await requireAdmin(req);
  if (!adminUser) return NextResponse.json({ error: "Not authorized." }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isBody(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  const update: Record<string, boolean> = {};
  if (body.isAdmin !== undefined) update.is_admin = body.isAdmin;
  if (body.autopilotAdminGrant !== undefined) update.autopilot_admin_grant = body.autopilotAdminGrant;
  if (body.survivorAccessApproved !== undefined) update.survivor_access_approved = body.survivorAccessApproved;

  const admin = createAdminClient();
  const { error } = await admin.from("profiles").update(update).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

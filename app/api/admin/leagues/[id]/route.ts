import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin } from "@/lib/auth/requireAdmin";

interface Body {
  autopilotEnabled: boolean;
}

function isBody(body: unknown): body is Body {
  return typeof body === "object" && body !== null && typeof (body as Record<string, unknown>).autopilotEnabled === "boolean";
}

// Sets leagues.autopilot_enabled directly — this is the same flag the cron
// sweep (app/api/cron/autopilot-run/route.ts) filters on before even
// checking entitlement, so an admin can stage a league for Auto-Pilot
// (or pull it back out) independent of whether its owner has real
// entitlement yet.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const adminUser = await requireAdmin(req);
  if (!adminUser) return NextResponse.json({ error: "Not authorized." }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isBody(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  const admin = createAdminClient();
  const { error } = await admin.from("leagues").update({ autopilot_enabled: body.autopilotEnabled }).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

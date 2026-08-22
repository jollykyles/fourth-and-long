import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin } from "@/lib/auth/requireAdmin";

interface Body {
  signupsEnabled: boolean;
}

function isBody(body: unknown): body is Body {
  return typeof body === "object" && body !== null && typeof (body as Record<string, unknown>).signupsEnabled === "boolean";
}

// Flips the one site-wide toggle the admin center controls today — see
// app/api/system/signups-enabled/route.ts (the public read side the signup
// page checks) and 0016_admin_and_autopilot_grant.sql's comment for why
// this is an app-layer gate only, not a full block on Supabase's own Auth
// API.
export async function PATCH(req: Request) {
  const adminUser = await requireAdmin(req);
  if (!adminUser) return NextResponse.json({ error: "Not authorized." }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isBody(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  const admin = createAdminClient();
  const { error } = await admin.from("app_settings").update({ signups_enabled: body.signupsEnabled }).eq("id", 1);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

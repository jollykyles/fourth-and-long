import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin } from "@/lib/auth/requireAdmin";

interface Body {
  signupsEnabled?: boolean;
  // ISO date string, or null to clear it — the shared cutoff every
  // "season" plan purchase expires on (see lib/subscriptions/
  // hasActiveAutopilot.ts). Admin-set rather than hardcoded since "week
  // 18" falls on a different real date every year.
  seasonPassExpiresAt?: string | null;
}

function isBody(body: unknown): body is Body {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  if (b.signupsEnabled !== undefined && typeof b.signupsEnabled !== "boolean") return false;
  if (b.seasonPassExpiresAt !== undefined && b.seasonPassExpiresAt !== null && typeof b.seasonPassExpiresAt !== "string") return false;
  return b.signupsEnabled !== undefined || b.seasonPassExpiresAt !== undefined;
}

// Flips the site-wide toggles the admin center controls — see
// app/api/system/signups-enabled/route.ts (the public read side the signup
// page checks) and 0016_admin_and_autopilot_grant.sql's comment for why
// signups-closed is an app-layer gate only, not a full block on Supabase's
// own Auth API.
export async function PATCH(req: Request) {
  const adminUser = await requireAdmin(req);
  if (!adminUser) return NextResponse.json({ error: "Not authorized." }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isBody(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  const update: Record<string, boolean | string | null> = {};
  if (body.signupsEnabled !== undefined) update.signups_enabled = body.signupsEnabled;
  if (body.seasonPassExpiresAt !== undefined) update.season_pass_expires_at = body.seasonPassExpiresAt;

  const admin = createAdminClient();
  const { error } = await admin.from("app_settings").update(update).eq("id", 1);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

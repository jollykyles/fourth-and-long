import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin } from "@/lib/auth/requireAdmin";

// Everything the admin center's one page needs in a single round trip —
// every league across every user (not just the admin's own), every
// profile's admin/grant flags, and the site-wide settings singleton.
export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (!admin) return NextResponse.json({ error: "Not authorized." }, { status: 403 });

  const supabase = createAdminClient();

  const [{ data: leagues }, { data: profiles }, { data: settings }] = await Promise.all([
    supabase
      .from("leagues")
      .select("id, user_id, platform, league_name, season, autopilot_enabled, espn_league_id, espn_team_id, is_active, created_at")
      .order("created_at", { ascending: false }),
    supabase
      .from("profiles")
      .select("id, email, is_admin, autopilot_admin_grant, survivor_access_approved, survivor_access_requested_at, created_at")
      .order("created_at", { ascending: false }),
    supabase.from("app_settings").select("signups_enabled, season_pass_expires_at").eq("id", 1).single(),
  ]);

  return NextResponse.json({
    leagues: leagues ?? [],
    profiles: profiles ?? [],
    signupsEnabled: settings?.signups_enabled ?? true,
    seasonPassExpiresAt: settings?.season_pass_expires_at ?? null,
  });
}

import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";

// Mirrors resolveAuthedUser's two-path auth (cookie session or extension
// bearer token) and adds one more check on top: profiles.is_admin, set only
// by hand (supabase/migrations/0016_admin_and_autopilot_grant.sql) — no
// self-serve path grants this to anyone, on purpose.
export async function requireAdmin(req: Request): Promise<{ userId: string } | null> {
  const authed = await resolveAuthedUser(req);
  if (!authed) return null;

  const admin = createAdminClient();
  const { data } = await admin.from("profiles").select("is_admin").eq("id", authed.userId).maybeSingle();
  return data?.is_admin ? { userId: authed.userId } : null;
}

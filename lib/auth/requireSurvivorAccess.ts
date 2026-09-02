import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";

export type SurvivorAccessResult = { userId: string; email: string } | "not_signed_in" | "not_approved";

// Mirrors lib/auth/requireAdmin.ts's shape exactly, but a distinct check:
// survivor access is its own approval flag (profiles.survivor_access_
// approved), granted per-user by the admin center's own "Survivor Pool
// Access" section — is_admin always implies access too (the founder
// never needs to separately approve themselves), same as requireAdmin
// implicitly covers the founder without a second flag.
export async function requireSurvivorAccess(req: Request): Promise<SurvivorAccessResult> {
  const authed = await resolveAuthedUser(req);
  if (!authed) return "not_signed_in";

  const admin = createAdminClient();
  const { data } = await admin.from("profiles").select("email, is_admin, survivor_access_approved").eq("id", authed.userId).maybeSingle();
  if (!data) return "not_signed_in";
  if (data.is_admin || data.survivor_access_approved) return { userId: authed.userId, email: data.email };
  return "not_approved";
}

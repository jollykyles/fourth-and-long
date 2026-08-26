import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin } from "@/lib/auth/requireAdmin";

// Deliberately never lets an admin see or set a user's password directly —
// this triggers Supabase's own recovery-email flow for the target user, the
// same one a self-serve "forgot password" would use. The admin never learns
// the new password; the user sets it themselves after clicking the emailed
// link, which lands on /auth/callback (exchanges the recovery code for a
// session) and from there can use the password form already on /account.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const adminUser = await requireAdmin(req);
  if (!adminUser) return NextResponse.json({ error: "Not authorized." }, { status: 403 });

  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("email").eq("id", id).maybeSingle();
  if (!profile?.email) return NextResponse.json({ error: "User not found." }, { status: 404 });

  const origin = new URL(req.url).origin;
  const { error } = await admin.auth.resetPasswordForEmail(profile.email, {
    redirectTo: `${origin}/auth/callback`,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}

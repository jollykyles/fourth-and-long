import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";

// Deliberately NOT gated by requireSurvivorAccess — the whole point is a
// signed-in-but-not-yet-approved user reaching this. Just records the
// request timestamp; the admin center is what actually grants access
// (profiles.survivor_access_approved), never this route itself.
export async function POST(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();
  const { error } = await admin
    .from("profiles")
    .update({ survivor_access_requested_at: new Date().toISOString() })
    .eq("id", authed.userId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}

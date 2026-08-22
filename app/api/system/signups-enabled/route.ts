import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

// Unauthenticated on purpose — the signup page itself has to read this
// before anyone has a session. Fails OPEN (defaults true) on any read
// error, so a transient DB hiccup degrades to "signups behave as if this
// feature doesn't exist" rather than locking everyone out.
export async function GET() {
  const admin = createAdminClient();
  const { data } = await admin.from("app_settings").select("signups_enabled").eq("id", 1).maybeSingle();
  return NextResponse.json({ enabled: data?.signups_enabled ?? true });
}

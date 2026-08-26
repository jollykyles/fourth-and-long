import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { safeNextPath } from "@/lib/auth/nextParam";

// Hit after clicking the email confirmation link — exchanges the one-time
// code for a real session, then sends the user into the app.
export async function GET(req: Request) {
  const { searchParams, origin } = new URL(req.url);
  const code = searchParams.get("code");

  if (code) {
    const supabase = await createClient();
    await supabase.auth.exchangeCodeForSession(code);
  }

  // signup/page.tsx threads a `next` through emailRedirectTo (e.g. back to
  // /extension/connect, so the extension auth handoff actually completes
  // after email confirmation instead of stranding the user on /dashboard).
  // Falling back to /dashboard when absent: it already branches on whether
  // any leagues exist yet (see app/(app)/dashboard/page.tsx), so a
  // returning user (e.g. a magic-link/email re-confirmation hitting this
  // same callback with no `next`) lands on their roster instead of being
  // sent through onboarding again.
  const next = safeNextPath(searchParams.get("next"));
  return NextResponse.redirect(`${origin}${next ?? "/dashboard"}`);
}

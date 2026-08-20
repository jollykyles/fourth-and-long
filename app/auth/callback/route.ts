import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// Hit after clicking the email confirmation link — exchanges the one-time
// code for a real session, then sends the user into the app.
export async function GET(req: Request) {
  const { searchParams, origin } = new URL(req.url);
  const code = searchParams.get("code");

  if (code) {
    const supabase = await createClient();
    await supabase.auth.exchangeCodeForSession(code);
  }

  // /dashboard itself already branches on whether any leagues exist yet
  // (see app/(app)/dashboard/page.tsx) — pointing here instead of directly
  // at /leagues/connect means a returning user (e.g. a magic-link/email
  // re-confirmation hitting this same callback) lands on their roster
  // instead of being sent through onboarding again.
  return NextResponse.redirect(`${origin}/dashboard`);
}

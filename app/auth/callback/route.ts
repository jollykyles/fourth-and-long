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

  return NextResponse.redirect(`${origin}/leagues/connect`);
}

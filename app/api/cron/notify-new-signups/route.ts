import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/notifications/resend";

function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

// Poll-and-mark, not a DB webhook — see supabase/migrations/
// 0033_signup_notification.sql for why: profiles rows come from a pure DB
// trigger, deliberately decoupled from application code for robustness,
// so this picks up anything not yet notified instead of hooking into that
// insert directly. Runs frequently (see .github/workflows/
// notify-new-signups.yml) so "new signup" still feels close to real-time
// without adding new infrastructure beyond the CRON_SECRET pattern every
// other intraday job here already uses.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const adminEmail = process.env.ADMIN_ALERT_EMAIL;
  const admin = createAdminClient();

  const { data: newProfiles, error } = await admin
    .from("profiles")
    .select("id, email, created_at")
    .eq("signup_notified", false)
    .order("created_at", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!newProfiles || newProfiles.length === 0) return NextResponse.json({ notified: 0 });

  if (adminEmail) {
    const text =
      newProfiles.length === 1
        ? `New signup: ${newProfiles[0].email}`
        : `${newProfiles.length} new signups:\n\n${newProfiles.map((p) => `- ${p.email}`).join("\n")}`;
    try {
      await sendEmail({ to: adminEmail, subject: `[4th & Long] New signup${newProfiles.length > 1 ? "s" : ""}`, text });
    } catch (err) {
      // Don't mark as notified if the email itself failed — better to
      // retry next run than silently lose it.
      console.error("notify-new-signups: send failed", err);
      return NextResponse.json({ error: "Email send failed, not marking notified." }, { status: 500 });
    }
  }

  await admin
    .from("profiles")
    .update({ signup_notified: true })
    .in("id", newProfiles.map((p) => p.id));

  return NextResponse.json({ notified: newProfiles.length });
}

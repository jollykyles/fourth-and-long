import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

// Real entitlement fails closed by construction: a "monthly" row only
// counts while status is "active" AND Stripe's own current_period_end
// (refreshed on every customer.subscription.updated webhook) hasn't
// passed — a canceled-but-not-yet-expired subscription still counts
// (matches how every real subscription product works: canceling stops
// the next renewal, doesn't yank access already paid for). A "season"
// row has no per-purchase expiry of its own; every season-pass buyer
// shares the same admin-set app_settings.season_pass_expires_at cutoff.
//
// Two deliberate bypasses on top of the real subscription check:
//
// 1. AUTOPILOT_DEV_BYPASS, for testing paid-gated features (Swap/Fill on
//    the dashboard) before billing exists, without hand-inserting/deleting
//    a subscriptions row every time. Double-gated on NODE_ENV so it's
//    structurally inert outside local dev — even if this var ever ended up
//    set in a real deployment (copy-pasted into a hosting provider's env
//    dashboard, say, entirely possible since .env.local itself is
//    gitignored and never ships), production still can't honor it.
//
// 2. profiles.autopilot_admin_grant — an admin-only, per-user override
//    (set via the admin center, supabase/migrations/0016_admin_and_
//    autopilot_grant.sql), for granting a real person real entitlement
//    without a real Stripe purchase — e.g. comping an account, or testing
//    the product end-to-end in production before charging anyone.
export async function hasActiveAutopilot(userId: string): Promise<boolean> {
  if (process.env.NODE_ENV !== "production" && process.env.AUTOPILOT_DEV_BYPASS === "true") {
    return true;
  }

  const admin = createAdminClient();

  const { data: profile } = await admin.from("profiles").select("autopilot_admin_grant").eq("id", userId).maybeSingle();
  if (profile?.autopilot_admin_grant) return true;

  const nowIso = new Date().toISOString();

  const { data: monthly } = await admin
    .from("subscriptions")
    .select("id")
    .eq("user_id", userId)
    .eq("plan", "monthly")
    .eq("status", "active")
    .gt("current_period_end", nowIso)
    .maybeSingle();
  if (monthly) return true;

  const { data: season } = await admin
    .from("subscriptions")
    .select("id")
    .eq("user_id", userId)
    .eq("plan", "season")
    .eq("status", "active")
    .maybeSingle();
  if (!season) return false;

  const { data: settings } = await admin.from("app_settings").select("season_pass_expires_at").eq("id", 1).maybeSingle();
  return !!settings?.season_pass_expires_at && settings.season_pass_expires_at > nowIso;
}

export type AutopilotSubscriptionStatus = "active" | "past_due" | "none";

// A richer read than the plain boolean above, for the one place (the
// account page's billing section) that needs to tell "never subscribed"
// apart from "subscribed, but the last payment failed" — both are
// !entitled, but a declined card deserves "update your card," not the
// same generic upgrade prompt. Still fails closed the same way: only
// "active" from hasActiveAutopilot's own check counts as real
// entitlement; this never grants anything past_due wouldn't already get
// denied by that function.
export async function getAutopilotStatus(userId: string): Promise<AutopilotSubscriptionStatus> {
  if (await hasActiveAutopilot(userId)) return "active";

  const admin = createAdminClient();
  const { data } = await admin
    .from("subscriptions")
    .select("id")
    .eq("user_id", userId)
    .eq("plan", "monthly")
    .eq("status", "past_due")
    .maybeSingle();
  return data ? "past_due" : "none";
}

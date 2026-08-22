import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

// Real entitlement fails closed by construction, not by a special case:
// AUTOPILOT_PLAN_VARIANT_ID is unset until the Lemon Squeezy product for
// this tier actually exists (see app/api/webhooks/lemonsqueezy/, currently
// unbuilt), so the query below can never match a real subscription row
// until then.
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
//    autopilot_grant.sql), for granting a real person real entitlement in
//    PRODUCTION before Lemon Squeezy is wired up. Unlike bypass #1, this
//    one deliberately does work in production — it's meant to (the whole
//    point is letting the founder or an invited tester actually run this
//    against a real league before checkout exists) — but nothing sets it
//    except a direct DB write an admin makes, so it can never be self-
//    granted or triggered by a bot signing up.
export async function hasActiveAutopilot(userId: string): Promise<boolean> {
  if (process.env.NODE_ENV !== "production" && process.env.AUTOPILOT_DEV_BYPASS === "true") {
    return true;
  }

  const admin = createAdminClient();

  const { data: profile } = await admin.from("profiles").select("autopilot_admin_grant").eq("id", userId).maybeSingle();
  if (profile?.autopilot_admin_grant) return true;

  const variantId = process.env.AUTOPILOT_PLAN_VARIANT_ID;
  if (!variantId) return false;

  const { data } = await admin
    .from("subscriptions")
    .select("id")
    .eq("user_id", userId)
    .eq("plan_variant_id", variantId)
    .in("status", ["active", "on_trial"])
    .maybeSingle();

  return !!data;
}

import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

// Real entitlement fails closed by construction, not by a special case:
// AUTOPILOT_PLAN_VARIANT_ID is unset until the Lemon Squeezy product for
// this tier actually exists (see app/api/webhooks/lemonsqueezy/, currently
// unbuilt), so the query below can never match a real subscription row
// until then.
//
// The one deliberate bypass: AUTOPILOT_DEV_BYPASS, for testing paid-gated
// features (Swap/Fill on the dashboard) before billing exists, without
// hand-inserting/deleting a subscriptions row every time. Double-gated on
// NODE_ENV so it's structurally inert outside local dev — even if this var
// ever ended up set in a real deployment (copy-pasted into a hosting
// provider's env dashboard, say, entirely possible since .env.local itself
// is gitignored and never ships), production still can't honor it. Turn
// this off (delete the line or set it to anything other than "true" in
// .env.local) before going live — it is NOT a substitute for the real
// subscriptions-table check and must not ship live with it on.
export async function hasActiveAutopilot(userId: string): Promise<boolean> {
  if (process.env.NODE_ENV !== "production" && process.env.AUTOPILOT_DEV_BYPASS === "true") {
    return true;
  }

  const variantId = process.env.AUTOPILOT_PLAN_VARIANT_ID;
  if (!variantId) return false;

  const admin = createAdminClient();
  const { data } = await admin
    .from("subscriptions")
    .select("id")
    .eq("user_id", userId)
    .eq("plan_variant_id", variantId)
    .in("status", ["active", "on_trial"])
    .maybeSingle();

  return !!data;
}

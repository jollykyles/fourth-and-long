import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { getStripeClient } from "@/lib/stripe/client";

// Stripe's own hosted Billing Portal — lets a customer cancel, update
// their payment method, or view invoices without this project building
// any of that UI itself. Needs a real stripe_customer_id, which only
// exists once someone has actually completed a checkout (see
// app/api/webhooks/stripe/route.ts's checkout.session.completed handler,
// the only place a subscriptions row is created) — most recent row wins
// if someone somehow has more than one (e.g. a season pass and a monthly
// both on file), since Stripe's customer id is the same either way for
// the same person's checkouts.
export async function POST(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();
  const { data: subscription } = await admin
    .from("subscriptions")
    .select("stripe_customer_id")
    .eq("user_id", authed.userId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!subscription) return NextResponse.json({ error: "No billing history found for this account." }, { status: 404 });

  const origin = new URL(req.url).origin;
  const stripe = getStripeClient();

  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: subscription.stripe_customer_id,
      return_url: `${origin}/dashboard`,
    });
    return NextResponse.json({ url: session.url });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't open billing portal." }, { status: 502 });
  }
}

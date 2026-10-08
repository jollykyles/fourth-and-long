import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStripeClient } from "@/lib/stripe/client";
import { sendEmail } from "@/lib/notifications/resend";
import type Stripe from "stripe";

// Best-effort only — a notification failing must never turn a real,
// already-successful purchase into a 500 back to Stripe (which would
// trigger a pointless retry of an insert that already happened). Reuses
// the same ADMIN_ALERT_EMAIL/Resend setup as lib/notifications/
// alertAdmin.ts, just for a real "something good happened" event instead
// of a failure — asked for directly, 2026-09-25, after a real signup
// landed with zero visibility into it having happened at all.
async function notifyAdminOfNewSubscriber(email: string, plan: "monthly" | "season"): Promise<void> {
  const adminEmail = process.env.ADMIN_ALERT_EMAIL;
  if (!adminEmail) return;
  await sendEmail({
    to: adminEmail,
    subject: `[4th & Long] New Auto-Pilot subscriber (${plan})`,
    text: `${email} just subscribed — ${plan === "monthly" ? "$5/mo" : "$20 season pass"}.`,
  }).catch((err) => console.error("notifyAdminOfNewSubscriber failed", err));
}

// The three events the real webhook endpoint (created directly in the
// Stripe Dashboard, confirmed via a direct API read of the endpoint
// object) is actually subscribed to — checkout.session.completed is the
// only place a subscriptions row gets created at all; the other two only
// ever update a row that already exists.
export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    // Fails closed, not open — an unset secret must never fall back to
    // trusting an unverified payload.
    return NextResponse.json({ error: "Webhook not configured." }, { status: 500 });
  }

  const signature = req.headers.get("stripe-signature");
  if (!signature) return NextResponse.json({ error: "Missing signature." }, { status: 400 });

  const rawBody = await req.text();
  const stripe = getStripeClient();

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, secret);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Invalid signature." }, { status: 400 });
  }

  const admin = createAdminClient();

  // Deliberately NOT try/caught into a 200 — a thrown error here becomes a
  // 500, and Stripe retries a failed webhook delivery with backoff for
  // several days. That's the correct recovery path for a transient DB
  // hiccup on checkout.session.completed specifically: the alternative
  // (swallow and return 200) would mean a real charge went through with
  // no entitlement ever granted and no automatic way to notice. Worth
  // being explicit about the fallback if retries are ever exhausted on a
  // genuinely broken row: profiles.autopilot_admin_grant (the admin
  // center) is the manual override already built for exactly this.
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      const userId = session.client_reference_id ?? session.metadata?.userId;
      const plan = session.metadata?.plan === "season" ? "season" : "monthly";
      if (!userId) break; // Nothing to attach this purchase to — shouldn't happen since this route always sets it, but never throw on a shape this hasn't seen before.

      const customerId = typeof session.customer === "string" ? session.customer : (session.customer?.id ?? null);
      if (!customerId) break;

      let currentPeriodEnd: string | null = null;
      let stripeSubscriptionId: string | null = null;
      if (plan === "monthly" && session.subscription) {
        stripeSubscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
        const subscription = await stripe.subscriptions.retrieve(stripeSubscriptionId);
        // Null-safe for the same reason as the customer.subscription.updated
        // case below — subscription.items.data is a plain array with no
        // runtime guarantee of a first element, and a crash right here is
        // the worst possible place for it: it happens BEFORE the insert
        // just below, so a real charge would go through with no
        // subscriptions row and no entitlement ever granted, silently.
        // null is still a legitimate value for this column (see its own
        // comment on the insert), so this stays honest rather than
        // guessing a date.
        const rawPeriodEnd = subscription.items.data[0]?.current_period_end;
        currentPeriodEnd = rawPeriodEnd ? new Date(rawPeriodEnd * 1000).toISOString() : null;
      }

      await admin.from("subscriptions").insert({
        user_id: userId,
        stripe_customer_id: customerId,
        stripe_checkout_session_id: session.id,
        stripe_subscription_id: stripeSubscriptionId,
        plan,
        status: "active",
        current_period_end: currentPeriodEnd,
      });

      const { data: buyerProfile } = await admin.from("profiles").select("email").eq("id", userId).maybeSingle();
      if (buyerProfile?.email) await notifyAdminOfNewSubscriber(buyerProfile.email, plan);
      break;
    }

    case "customer.subscription.updated": {
      const subscription = event.data.object as Stripe.Subscription;
      // subscription.items.data is typed as a plain array — nothing
      // guarantees a first element at runtime, and this is the exact same
      // unguarded new Date(possibly-missing-value) shape that caused a
      // real, confirmed production crash elsewhere (see lib/espn/
      // client.ts's EspnPendingTransaction.processDate fix) — there it
      // took down an entire Auto-Pilot sweep; here it would take down a
      // real billing-status update and leave Stripe retrying a webhook
      // that will never succeed. Null-safe: status alone is still fully
      // computable from subscription.status regardless, so a missing
      // item only skips refreshing current_period_end rather than
      // failing the whole update.
      const rawPeriodEnd = subscription.items.data[0]?.current_period_end;
      const currentPeriodEnd = rawPeriodEnd ? new Date(rawPeriodEnd * 1000).toISOString() : null;
      // "active" or "trialing" both mean the customer can use Auto-Pilot.
      // "past_due" (a declined card, during Stripe's own dunning retry
      // window — the subscription is NOT cancelled yet) is kept as its own
      // status rather than collapsed into "canceled" like every other
      // non-active Stripe status still is (unpaid, incomplete_expired):
      // hasActiveAutopilot only ever counts "active" either way, so
      // entitlement itself is unaffected, but this lets the account page
      // tell a user their card needs attention instead of showing the
      // same "you never subscribed" upgrade prompt.
      const status =
        subscription.status === "active" || subscription.status === "trialing"
          ? "active"
          : subscription.status === "past_due"
            ? "past_due"
            : "canceled";
      await admin
        .from("subscriptions")
        .update({
          status,
          // Only touches current_period_end when this event actually gave
          // us a real one — explicitly writing null here would wipe out a
          // perfectly good existing value for no reason, on an update that
          // otherwise has nothing to do with the billing period at all.
          ...(currentPeriodEnd ? { current_period_end: currentPeriodEnd } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq("stripe_subscription_id", subscription.id);
      break;
    }

    case "customer.subscription.deleted": {
      const subscription = event.data.object as Stripe.Subscription;
      await admin
        .from("subscriptions")
        .update({ status: "canceled", updated_at: new Date().toISOString() })
        .eq("stripe_subscription_id", subscription.id);
      break;
    }
  }

  return NextResponse.json({ received: true });
}

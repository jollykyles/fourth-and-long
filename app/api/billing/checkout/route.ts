import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { getStripeClient, getMonthlyPriceId, getSeasonPriceId } from "@/lib/stripe/client";

interface CheckoutBody {
  plan: "monthly" | "season";
}

function isCheckoutBody(body: unknown): body is CheckoutBody {
  return typeof body === "object" && body !== null && ((body as Record<string, unknown>).plan === "monthly" || (body as Record<string, unknown>).plan === "season");
}

// Creates a Stripe-hosted Checkout Session and hands back its URL for the
// client to redirect to — confirmed shape against Stripe's real Managed
// Payments setup docs (managed_payments[enabled]: true, mode "subscription"
// for the recurring monthly plan vs "payment" for the one-time season
// pass). client_reference_id carries our own user id through to the
// checkout.session.completed webhook, which is the only place a
// subscriptions row actually gets created — this route only starts the
// checkout, it never grants entitlement itself.
export async function POST(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isCheckoutBody(body)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });

  const origin = new URL(req.url).origin;
  const stripe = getStripeClient();

  try {
    const session = await stripe.checkout.sessions.create({
      mode: body.plan === "monthly" ? "subscription" : "payment",
      line_items: [{ price: body.plan === "monthly" ? getMonthlyPriceId() : getSeasonPriceId(), quantity: 1 }],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- managed_payments isn't in this SDK version's checkout.sessions.create types yet (the feature launched after this SDK release), but it's the confirmed real parameter Stripe's own docs specify.
      managed_payments: { enabled: true } as any,
      client_reference_id: authed.userId,
      metadata: { userId: authed.userId, plan: body.plan },
      success_url: `${origin}/extension/upgrade?checkout=success`,
      cancel_url: `${origin}/extension/upgrade?checkout=cancelled`,
    });
    if (!session.url) throw new Error("Stripe didn't return a checkout URL.");
    return NextResponse.json({ url: session.url });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't start checkout." }, { status: 502 });
  }
}

import "server-only";
import Stripe from "stripe";

// Managed Payments (Stripe's own merchant-of-record product, launched
// April 2026) — confirmed via Stripe's real setup docs, not guessed:
// https://docs.stripe.com/payments/managed-payments/set-up. No apiVersion
// pinned here on purpose — the installed SDK's own default
// ("2026-07-29.dahlia") already matches the version this account's real
// webhook endpoint was created against (confirmed via a direct API read
// of the endpoint object), so pinning it separately would just be a
// second place for the two to drift apart.
let stripeClient: Stripe | null = null;

export function getStripeClient(): Stripe {
  if (stripeClient) return stripeClient;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not configured.");
  stripeClient = new Stripe(key);
  return stripeClient;
}

// The two real Price ids created in the Stripe Dashboard, confirmed live
// against the API before being wired up here (price_...VbA...: $5.00/mo
// recurring; price_...W4A...: $20.00 one-time) — never hardcoded as
// literals, always read from env so a test-mode swap doesn't need a code
// change.
export function getMonthlyPriceId(): string {
  const id = process.env.STRIPE_PRICE_MONTHLY;
  if (!id) throw new Error("STRIPE_PRICE_MONTHLY is not configured.");
  return id;
}

export function getSeasonPriceId(): string {
  const id = process.env.STRIPE_PRICE_SEASON;
  if (!id) throw new Error("STRIPE_PRICE_SEASON is not configured.");
  return id;
}

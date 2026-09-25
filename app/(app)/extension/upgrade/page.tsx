"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { BrandMark } from "@/components/AuthShell";
import { IconCheck, IconCheckCircle, IconFootball, IconSpinner } from "@/components/icons";

// Opened by the sidebar (extension/components/sidebar/SyncedRosterPlan.tsx)
// when a signed-in-but-unsubscribed user clicks a suggestion's Swap/Add
// button — that execution goes straight from the browser to ESPN's API,
// never through our backend, so there's no server-side checkpoint to
// redirect from; the extension checks entitlement itself first and sends
// the user here instead of executing.
//
// Two real plans, both backed by Stripe Managed Payments (confirmed real
// Price ids, see lib/stripe/client.ts) — POSTing to /api/billing/checkout
// creates a real Checkout Session and this page redirects to Stripe's own
// hosted payment page. Nothing here fakes a "not live yet" state anymore;
// this is the real thing.
export default function UpgradePage() {
  return (
    <Suspense fallback={null}>
      <UpgradeInner />
    </Suspense>
  );
}

const PLANS = [
  {
    key: "monthly" as const,
    name: "Monthly",
    price: "$5",
    period: "/month",
    body: "Cancel anytime — access continues through whatever period you already paid for.",
  },
  {
    key: "season" as const,
    name: "Season Pass",
    price: "$20",
    period: " once",
    body: "One payment, covers preseason through week 18. No recurring charge.",
  },
];

const INCLUDED = [
  "Sets your lineup automatically before every lock",
  "Submits waiver claims (FAAB or rotating priority) on its own",
  "Every move logged with the real reasoning behind it",
];

function UpgradeInner() {
  const searchParams = useSearchParams();
  const leagueName = searchParams.get("leagueName");
  const checkoutResult = searchParams.get("checkout"); // "success" | "cancelled", set by the redirect back from Stripe
  const [loadingPlan, setLoadingPlan] = useState<"monthly" | "season" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function startCheckout(plan: "monthly" | "season") {
    setError(null);
    setLoadingPlan(plan);
    try {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't start checkout.");
      window.location.href = data.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start checkout.");
      setLoadingPlan(null);
    }
  }

  // Real gap found 2026-09-25, from a real live purchase: this page had no
  // success handling at all — checkoutResult === "success" fell straight
  // through to the exact same plan-picker below, fully clickable, with
  // zero confirmation the payment went through. Best case that's just
  // confusing; worst case someone re-clicks "Get Monthly" thinking the
  // first attempt didn't register and pays twice.
  if (checkoutResult === "success") {
    return (
      <main className="relative mx-auto flex min-h-[calc(100vh-1px)] max-w-lg flex-col items-center justify-center overflow-hidden px-6 py-16 text-center">
        <div className="animate-fade-up relative w-full">
          <IconCheckCircle size={40} className="mx-auto text-accent-good" />
          <h1 className="mt-3 font-display text-2xl font-extrabold tracking-wide text-chalk">You&apos;re subscribed</h1>
          <p className="mt-2 text-sm text-chalk-dim">
            Auto-Pilot is paid for{leagueName ? <> — head back to <span className="font-semibold text-chalk">{leagueName}</span></> : ""} on your
            dashboard to turn it on for a team.
          </p>
          <a
            href="/dashboard"
            className="mt-6 flex items-center justify-center gap-2 rounded-card bg-accent px-4 py-2.5 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98]"
          >
            Go to dashboard
          </a>
        </div>
      </main>
    );
  }

  return (
    <main className="relative mx-auto flex min-h-[calc(100vh-1px)] max-w-2xl flex-col items-center justify-center overflow-hidden px-6 py-16 text-center">
      <IconFootball size={260} className="animate-float-slow pointer-events-none absolute -right-20 -top-6 text-accent/[0.07] -rotate-12" aria-hidden />

      <div className="animate-fade-up relative w-full">
        <BrandMark size={30} />
        <h1 className="mt-3 font-display text-2xl font-extrabold tracking-wide text-chalk">AUTO-PILOT</h1>
        <p className="mt-2 text-sm text-chalk-dim">
          4th &amp; Long acts on suggestions for{" "}
          {leagueName ? <span className="font-semibold text-chalk">{leagueName}</span> : "your team"} automatically —
          no clicking required.
        </p>

        {checkoutResult === "cancelled" && (
          <p className="mt-4 text-sm text-accent-x">Checkout was cancelled — nothing was charged.</p>
        )}
        {error && <p className="mt-4 text-sm text-accent-x">{error}</p>}

        {/* Reachable from more than just an ESPN league's own suggestion
            panel (e.g. the account page's plain "See plans" link, with no
            league context at all) — real gap found in a general audit:
            nothing anywhere told a Sleeper-only visitor Auto-Pilot's real
            ESPN roster automation wouldn't do anything for their team
            before they paid for it. Shown unconditionally rather than
            detected per-visitor, since it's accurate and harmless to see
            even for an ESPN user already about to subscribe. */}
        <p className="mt-4 text-xs text-chalk-dim">
          Auto-Pilot manages ESPN leagues only right now — Sleeper leagues stay free, read-only suggestions.
        </p>

        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {PLANS.map((plan) => (
            <div key={plan.key} className="flex flex-col rounded-card-lg border border-wire bg-board-raised/60 p-6 text-left shadow-[var(--shadow-raised)] backdrop-blur">
              <span className="font-display text-sm font-bold tracking-wide text-chalk">{plan.name}</span>
              <div className="mt-1 flex items-baseline gap-1">
                <span className="font-display text-3xl font-extrabold text-accent">{plan.price}</span>
                <span className="text-sm text-chalk-dim">{plan.period}</span>
              </div>
              <p className="mt-2 text-xs text-chalk-dim">{plan.body}</p>
              <button
                onClick={() => startCheckout(plan.key)}
                disabled={loadingPlan !== null}
                className="mt-4 flex items-center justify-center gap-2 rounded-card bg-accent px-4 py-2.5 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 disabled:hover:scale-100"
              >
                {loadingPlan === plan.key && <IconSpinner size={14} />}
                {loadingPlan === plan.key ? "Redirecting…" : `Get ${plan.name}`}
              </button>
            </div>
          ))}
        </div>

        <ul className="mt-6 flex flex-col gap-2 text-left">
          {INCLUDED.map((item) => (
            <li key={item} className="flex items-start gap-2.5 text-sm text-chalk">
              <IconCheck size={15} className="mt-0.5 shrink-0 text-accent-good" />
              {item}
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}

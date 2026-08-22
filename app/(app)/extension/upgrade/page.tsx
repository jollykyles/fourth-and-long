"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { BrandMark } from "@/components/AuthShell";
import { IconCheck, IconClock, IconFootball } from "@/components/icons";

// Opened by the sidebar (extension/components/sidebar/SyncedRosterPlan.tsx)
// when a signed-in-but-unsubscribed user clicks a suggestion's Swap/Add
// button — that execution goes straight from the browser to ESPN's API,
// never through our backend, so there's no server-side checkpoint to
// redirect from; the extension checks entitlement itself first and sends
// the user here instead of executing. No checkout wired up yet (see
// lib/subscriptions/hasActiveAutopilot.ts and the empty
// app/api/webhooks/lemonsqueezy/ directory) — this is the honest "not live
// yet" placeholder until that exists, not a page pretending to charge you.
export default function UpgradePage() {
  return (
    <Suspense fallback={null}>
      <UpgradeInner />
    </Suspense>
  );
}

const INCLUDED = [
  "Sets your lineup automatically before every lock",
  "Submits waiver claims (FAAB or rotating priority) on its own",
  "Every move logged with the real reasoning behind it",
];

function UpgradeInner() {
  const searchParams = useSearchParams();
  const leagueName = searchParams.get("leagueName");

  return (
    <main className="relative mx-auto flex min-h-[calc(100vh-1px)] max-w-md flex-col items-center justify-center overflow-hidden px-6 py-16 text-center">
      <IconFootball size={260} className="animate-float-slow pointer-events-none absolute -right-20 -top-6 text-accent/[0.07] -rotate-12" aria-hidden />

      <div className="animate-fade-up relative w-full rounded-card-lg border border-wire bg-board-raised/60 p-7 shadow-[var(--shadow-raised)] backdrop-blur">
        <BrandMark size={30} />
        <h1 className="mt-3 font-display text-2xl font-extrabold tracking-wide text-chalk">AUTO-PILOT</h1>
        <div className="mt-1 flex items-baseline justify-center gap-1">
          <span className="font-display text-3xl font-extrabold text-accent">$5</span>
          <span className="text-sm text-chalk-dim">/month</span>
        </div>
        <p className="mt-2 text-sm text-chalk-dim">
          4th &amp; Long acts on suggestions for{" "}
          {leagueName ? <span className="font-semibold text-chalk">{leagueName}</span> : "your team"} automatically —
          no clicking required.
        </p>

        <ul className="mt-6 flex flex-col gap-2.5 text-left">
          {INCLUDED.map((item) => (
            <li key={item} className="flex items-start gap-2.5 text-sm text-chalk">
              <IconCheck size={15} className="mt-0.5 shrink-0 text-accent-good" />
              {item}
            </li>
          ))}
        </ul>

        <div className="mt-6 flex items-center justify-center gap-2 rounded-card border border-wire bg-board px-3.5 py-2.5 text-xs font-medium text-chalk-dim">
          <IconClock size={14} />
          Billing isn&apos;t live yet — check back soon.
        </div>
      </div>
    </main>
  );
}

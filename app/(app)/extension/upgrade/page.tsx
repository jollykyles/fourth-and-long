"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";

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

function UpgradeInner() {
  const searchParams = useSearchParams();
  const leagueName = searchParams.get("leagueName");

  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 px-6 py-16 text-center">
      <h1 className="text-2xl font-semibold">Auto-Pilot</h1>
      <p className="text-sm text-zinc-500">
        $5/month — 4th &amp; Long acts on suggestions for {leagueName ? <span className="font-medium text-zinc-900 dark:text-zinc-100">{leagueName}</span> : "your team"} automatically: setting your lineup and making waiver moves, no clicking required.
      </p>
      <p className="text-sm text-amber-600">Billing isn&apos;t live yet — check back soon.</p>
    </main>
  );
}

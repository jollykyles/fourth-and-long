"use client";

import Link from "next/link";
import { useExtensionInstalled, CHROME_STORE_URL } from "@/lib/useExtensionInstalled";
import { IconSpinner } from "@/components/icons";

// No more manual league ID / espn_s2 / SWID entry, anywhere — the extension
// reads those cookies itself (extension/entrypoints/background.ts) the
// moment it recognizes a real ESPN team page, via ConnectTeamPrompt.tsx.
// This page's only job is to get the user from "clicked New team" to that
// moment: install the extension if it's missing, or send them straight to
// fantasy.espn.com if it's already there.
export default function ConnectEspnLeaguePage() {
  const state = useExtensionInstalled();

  return (
    <main className="animate-fade-up mx-auto flex max-w-xl flex-col gap-6 px-6 py-16">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-wide text-chalk">Connect your ESPN team</h1>
        <p className="mt-2 text-sm text-chalk-dim">
          The 4th &amp; Long extension grabs your team automatically — no copying league IDs or session cookies by
          hand.
        </p>
      </div>

      {state === "checking" && (
        <div className="flex items-center gap-2 text-sm text-chalk-dim">
          <IconSpinner size={14} />
          Checking for the extension…
        </div>
      )}

      {state === "not-installed" && (
        <div className="flex flex-col gap-3 rounded-card-lg border border-wire bg-board-raised/50 px-5 py-4">
          <p className="text-sm text-chalk-dim">
            You&apos;ll need the extension installed first — once it&apos;s in, come back here (or just head to
            ESPN directly) and it&apos;ll take it from there.
          </p>
          {CHROME_STORE_URL ? (
            <a
              href={CHROME_STORE_URL}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center rounded-card bg-accent px-4 py-2.5 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98]"
            >
              Install the extension
            </a>
          ) : (
            <p className="text-sm text-accent-x">The Chrome Web Store listing isn&apos;t live yet.</p>
          )}
        </div>
      )}

      {state === "installed" && (
        <div className="flex flex-col gap-3 rounded-card-lg border border-wire bg-board-raised/50 px-5 py-4">
          <p className="text-sm text-chalk-dim">
            Open your team on ESPN — we&apos;ll recognize it and ask if you want to connect. One click and
            you&apos;re set.
          </p>
          <a
            href="https://fantasy.espn.com/"
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-center rounded-card bg-accent px-4 py-2.5 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98]"
          >
            Open fantasy.espn.com
          </a>
        </div>
      )}

      <p className="text-xs text-chalk-faint">
        Using Sleeper instead?{" "}
        <Link href="/leagues/connect/sleeper" className="font-medium text-accent underline underline-offset-2">
          Connect a Sleeper team
        </Link>
        .
      </p>
    </main>
  );
}

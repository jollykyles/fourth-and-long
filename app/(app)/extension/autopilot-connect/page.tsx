"use client";

import { Suspense, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { IconAlertTriangle, IconCheck, IconCheckCircle, IconSpinner } from "@/components/icons";

const EXTENSION_ID = process.env.NEXT_PUBLIC_EXTENSION_ID;

type Status = "ready" | "connecting" | "success" | "no-extension" | "missing-context" | "error";

// Opened by the sidebar's proactive prompt and "Enable Auto-Pilot" banner
// (extension/components/AutopilotPrompt.tsx and
// components/sidebar/SyncedRosterPlan.tsx), carrying
// leagueId/teamId/season/leagueName as query params. Unlike /extension/connect
// (the low-stakes auth-token handoff, which fires immediately on mount),
// this deliberately does NOT touch anything until the user reads the
// disclosure below and clicks — that explicit, specific, in-context moment
// is what makes reading the user's ESPN session cookies here materially
// different from what session-hijacking malware does with the same browser
// APIs: the disclosure IS the thing that makes this legitimate, not a
// technicality to route around. See extension/wxt.config.ts's "cookies"
// permission comment and extension/entrypoints/background.ts's
// autopilot-enable handler for the other halves of this flow.
//
// No subscription check here — connecting is free for any signed-in user
// (proxy.ts already gates the whole /extension prefix on that). What's
// actually paid is automated execution using these credentials, which
// doesn't exist yet — see lib/subscriptions/hasActiveAutopilot.ts, reserved
// for gating that once it's built, not this connection step.
export default function AutopilotConnectPage() {
  return (
    <Suspense fallback={<Centered><IconSpinner size={24} className="text-accent" /></Centered>}>
      <AutopilotConnectInner />
    </Suspense>
  );
}

const DISCLOSURE_ITEMS = [
  "Stored encrypted; only decrypted server-side at the moment it's actually used.",
  "Used only to manage this ESPN team — nothing else.",
  "You can disconnect it at any time, which deletes it.",
  "This turns Auto-Pilot ON for this team — 4th & Long will manage its lineup and waivers automatically. This step is free either way; automatic moves only actually run once you have an active subscription ($5/mo or a season pass), a separate step.",
];

function AutopilotConnectInner() {
  const searchParams = useSearchParams();
  const leagueId = searchParams.get("leagueId");
  const teamIdParam = searchParams.get("teamId");
  const season = searchParams.get("season");
  const leagueName = searchParams.get("leagueName");

  const [status, setStatus] = useState<Status>("ready");
  const [errorMessage, setErrorMessage] = useState("");

  function handleEnable() {
    if (!leagueId || !teamIdParam || !season || !leagueName) {
      setStatus("missing-context");
      return;
    }

    const chromeRuntime = (window as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome?.runtime;
    if (!EXTENSION_ID || !chromeRuntime?.sendMessage) {
      setStatus("no-extension");
      return;
    }

    setStatus("connecting");
    const sendMessage = chromeRuntime.sendMessage as (
      extensionId: string,
      message: unknown,
      callback: (response: { success: boolean; error?: string } | undefined) => void
    ) => void;

    sendMessage(
      EXTENSION_ID,
      {
        type: "fourth-and-long:autopilot-enable",
        leagueId,
        teamId: Number(teamIdParam),
        season,
        leagueName,
      },
      (response) => {
        if (response?.success) setStatus("success");
        else {
          setStatus("error");
          setErrorMessage(response?.error ?? "The extension couldn't finish connecting.");
        }
      }
    );
  }

  if (status === "ready" || status === "connecting" || status === "missing-context") {
    return (
      <main className="animate-fade-up mx-auto flex max-w-lg flex-col gap-6 px-6 py-16">
        <div>
          <h1 className="font-display text-2xl font-extrabold tracking-wide text-chalk">Connect ESPN</h1>
          <p className="mt-2 text-sm text-chalk-dim">
            {leagueName ? (
              <>
                For <span className="font-medium text-chalk">{leagueName}</span>.{" "}
              </>
            ) : null}
            Turns on Auto-Pilot for this team. This step itself is free — you&apos;re only ever charged if you
            separately subscribe.
          </p>
        </div>

        <div className="flex flex-col gap-3 rounded-card-lg border border-wire bg-board-raised/50 p-5 text-sm">
          <p className="font-medium text-chalk">What this does</p>
          <p className="text-chalk-dim">
            4th &amp; Long will read your ESPN login session directly from this browser — nothing to copy or paste —
            and store it, encrypted, so it&apos;s able to sign in as you and manage this team&apos;s roster: setting
            your weekly lineup and making waiver moves.
          </p>
          <ul className="flex flex-col gap-1.5">
            {DISCLOSURE_ITEMS.map((item) => (
              <li key={item} className="flex items-start gap-2 text-chalk-dim">
                <IconCheck size={13} className="mt-0.5 shrink-0 text-accent-good" />
                {item}
              </li>
            ))}
          </ul>
        </div>

        {status === "missing-context" && (
          <p className="flex items-center gap-2 text-sm text-accent-x">
            <IconAlertTriangle size={15} />
            Missing this league&apos;s info — open this page from the 4th &amp; Long panel on your ESPN roster page
            instead of directly.
          </p>
        )}

        <button
          onClick={handleEnable}
          disabled={status === "connecting"}
          className="flex items-center justify-center gap-2 rounded-card bg-accent px-4 py-2.5 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 disabled:hover:scale-100"
        >
          {status === "connecting" && <IconSpinner size={14} />}
          {status === "connecting" ? "Connecting…" : `I understand — enable Auto-Pilot${leagueName ? ` for ${leagueName}` : ""}`}
        </button>
      </main>
    );
  }

  if (status === "success") {
    return (
      <Centered>
        <IconCheckCircle size={36} className="text-accent-good" />
        <h1 className="mt-3 font-display text-xl font-extrabold tracking-wide text-chalk">Connected</h1>
        <p className="mt-2 text-sm text-chalk-dim">
          Auto-Pilot is on for this team — automatic moves start running once you have an active subscription.
        </p>
        {/* Real gap found 2026-09-25: this used to just say "you can close
            this tab" with no link anywhere — a dead end at exactly the
            moment intent is highest (someone who just read the disclosure
            and deliberately opted in). */}
        <a
          href={`/extension/upgrade${leagueName ? `?leagueName=${encodeURIComponent(leagueName)}` : ""}`}
          className="mt-5 flex items-center justify-center gap-2 rounded-card bg-accent px-4 py-2.5 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98]"
        >
          🔒 Subscribe now
        </a>
        <p className="mt-2 text-xs text-chalk-dim">Or close this tab and subscribe later from your account page.</p>
      </Centered>
    );
  }

  if (status === "no-extension") {
    return (
      <Centered>
        <IconAlertTriangle size={32} className="text-accent" />
        <h1 className="mt-3 font-display text-xl font-extrabold tracking-wide text-chalk">Extension not found</h1>
        <p className="mt-2 text-sm text-chalk-dim">Install the 4th &amp; Long extension first, then reopen this page.</p>
      </Centered>
    );
  }

  return (
    <Centered>
      <IconAlertTriangle size={32} className="text-accent-x" />
      <h1 className="mt-3 font-display text-xl font-extrabold tracking-wide text-chalk">Couldn&apos;t connect</h1>
      <p className="mt-2 text-sm text-accent-x">{errorMessage}</p>
    </Centered>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <main className="animate-fade-up mx-auto flex max-w-sm flex-col items-center px-6 py-16 text-center">{children}</main>;
}

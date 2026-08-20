"use client";

import { Suspense, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";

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
    <Suspense fallback={<Centered>Loading…</Centered>}>
      <AutopilotConnectInner />
    </Suspense>
  );
}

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
      <main className="mx-auto flex max-w-lg flex-col gap-6 px-6 py-16">
        <div>
          <h1 className="text-2xl font-semibold">Connect ESPN</h1>
          <p className="mt-2 text-sm text-zinc-500">
            {leagueName ? <>For <span className="font-medium text-zinc-900 dark:text-zinc-100">{leagueName}</span>. </> : null}
            Free — this just links the team, it doesn&apos;t charge you anything.
          </p>
        </div>

        <div className="flex flex-col gap-3 rounded-md border border-zinc-200 p-4 text-sm dark:border-zinc-800">
          <p className="font-medium text-zinc-900 dark:text-zinc-100">What this does</p>
          <p className="text-zinc-600 dark:text-zinc-400">
            4th &amp; Long will read your ESPN login session directly from this browser — nothing to copy or
            paste — and store it, encrypted, so it&apos;s able to sign in as you and manage this team&apos;s roster:
            setting your weekly lineup and making waiver moves.
          </p>
          <ul className="list-disc space-y-1 pl-5 text-zinc-600 dark:text-zinc-400">
            <li>Stored encrypted; only decrypted server-side at the moment it&apos;s actually used.</li>
            <li>Used only to manage this ESPN team — nothing else.</li>
            <li>You can disconnect it at any time, which deletes it.</li>
            <li>Connecting doesn&apos;t start anything automatic by itself — that&apos;s Auto-Pilot, a separate paid upgrade you can turn on later.</li>
          </ul>
        </div>

        {status === "missing-context" && (
          <p className="text-sm text-red-600">
            Missing this league&apos;s info — open this page from the 4th &amp; Long panel on your ESPN roster
            page instead of directly.
          </p>
        )}

        <button
          onClick={handleEnable}
          disabled={status === "connecting"}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-zinc-900"
        >
          {status === "connecting" ? "Connecting…" : `I understand — connect${leagueName ? ` ${leagueName}` : ""}`}
        </button>
      </main>
    );
  }

  if (status === "success") {
    return (
      <Centered>
        <h1 className="text-xl font-semibold">Connected</h1>
        <p className="mt-2 text-sm text-zinc-500">
          You can close this tab. Auto-Pilot itself (automatic management) is a separate upgrade — nothing acts on
          this yet until you turn that on.
        </p>
      </Centered>
    );
  }

  if (status === "no-extension") {
    return (
      <Centered>
        <h1 className="text-xl font-semibold">Extension not found</h1>
        <p className="mt-2 text-sm text-zinc-500">Install the 4th &amp; Long extension first, then reopen this page.</p>
      </Centered>
    );
  }

  return (
    <Centered>
      <h1 className="text-xl font-semibold">Couldn&apos;t connect</h1>
      <p className="mt-2 text-sm text-red-600">{errorMessage}</p>
    </Centered>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <main className="mx-auto max-w-sm px-6 py-16 text-center">{children}</main>;
}

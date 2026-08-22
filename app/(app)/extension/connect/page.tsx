"use client";

import { useEffect, useState } from "react";
import { IconAlertTriangle, IconCheckCircle, IconSpinner } from "@/components/icons";

const EXTENSION_ID = process.env.NEXT_PUBLIC_EXTENSION_ID;

type Status = "sending" | "success" | "no-extension" | "error";

// Reached only signed in (proxy.ts gates /extension). Mints a token via
// /api/extension/auth, then hands it to the installed extension through
// chrome.runtime.sendMessage — the externally_connectable half of the auth
// bridge (see extension/entrypoints/background.ts for the listener side).
// This page has no other job; it's meant to be opened by the extension's
// "Connect account" button and closed once done.
export default function ExtensionConnectPage() {
  const [status, setStatus] = useState<Status>("sending");
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    const chromeRuntime = (window as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome
      ?.runtime;
    if (!EXTENSION_ID || !chromeRuntime?.sendMessage) {
      setStatus("no-extension");
      return;
    }

    (async () => {
      try {
        const res = await fetch("/api/extension/auth", { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "Couldn't create a connection token.");

        const sendMessage = chromeRuntime.sendMessage as (
          extensionId: string,
          message: unknown,
          callback: (response: { success: boolean; error?: string } | undefined) => void
        ) => void;

        sendMessage(
          EXTENSION_ID,
          { type: "fourth-and-long:auth", token: data.token, email: data.email },
          (response) => {
            if (response?.success) setStatus("success");
            else {
              setStatus("error");
              setErrorMessage(response?.error ?? "The extension didn't accept the connection.");
            }
          }
        );
      } catch (err) {
        setStatus("error");
        setErrorMessage(err instanceof Error ? err.message : "Something went wrong.");
      }
    })();
  }, []);

  return (
    <main className="animate-fade-up mx-auto flex max-w-sm flex-col items-center gap-3 px-6 py-16 text-center">
      {status === "sending" && (
        <>
          <IconSpinner size={28} className="text-accent" />
          <p className="mt-1 text-chalk-dim">Connecting to the extension…</p>
        </>
      )}

      {status === "success" && (
        <>
          <IconCheckCircle size={36} className="text-accent-good" />
          <h1 className="font-display text-xl font-extrabold tracking-wide text-chalk">Connected</h1>
          <p className="text-sm text-chalk-dim">You can close this tab and head to your ESPN or Sleeper roster page.</p>
        </>
      )}

      {status === "no-extension" && (
        <>
          <IconAlertTriangle size={32} className="text-accent" />
          <h1 className="font-display text-xl font-extrabold tracking-wide text-chalk">Extension not found</h1>
          <p className="text-sm text-chalk-dim">Install the 4th &amp; Long extension first, then reopen this page.</p>
        </>
      )}

      {status === "error" && (
        <>
          <IconAlertTriangle size={32} className="text-accent-x" />
          <h1 className="font-display text-xl font-extrabold tracking-wide text-chalk">Couldn&apos;t connect</h1>
          <p className="text-sm text-accent-x">{errorMessage}</p>
        </>
      )}
    </main>
  );
}

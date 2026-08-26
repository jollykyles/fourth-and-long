"use client";

import { useEffect, useState } from "react";
import { IconClose } from "@/components/icons";

const EXTENSION_ID = process.env.NEXT_PUBLIC_EXTENSION_ID;
const CHROME_STORE_URL = process.env.NEXT_PUBLIC_CHROME_STORE_URL;
const DISMISSED_KEY = "fourth-and-long:install-banner-dismissed";

type ExtensionState = "checking" | "installed" | "not-installed";

// Pings the extension the same way app/(app)/extension/connect/page.tsx
// hands it a real auth token — chrome.runtime.sendMessage to a specific
// extension id. If nobody has that id installed, the callback fires with
// no response and chrome.runtime.lastError set (must be read inside the
// callback or Chrome logs an "Unchecked runtime.lastError" warning); a
// real install responds with { success: true } via the background
// listener's own "fourth-and-long:ping" case.
function useExtensionInstalled(): ExtensionState {
  const [state, setState] = useState<ExtensionState>("checking");

  useEffect(() => {
    const chromeRuntime = (window as { chrome?: { runtime?: { sendMessage?: unknown; lastError?: unknown } } }).chrome
      ?.runtime;
    if (!EXTENSION_ID || !chromeRuntime?.sendMessage) {
      setState("not-installed");
      return;
    }

    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        setState("not-installed");
      }
    }, 800);

    try {
      const sendMessage = chromeRuntime.sendMessage as (
        extensionId: string,
        message: unknown,
        callback: (response: { success?: boolean } | undefined) => void
      ) => void;
      sendMessage(EXTENSION_ID, { type: "fourth-and-long:ping" }, (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        void chromeRuntime.lastError; // read to suppress Chrome's unchecked-lastError console warning
        setState(response?.success ? "installed" : "not-installed");
      });
    } catch {
      settled = true;
      clearTimeout(timeout);
      setState("not-installed");
    }

    return () => {
      settled = true;
      clearTimeout(timeout);
    };
  }, []);

  return state;
}

// Shown once per (app) page load for a signed-in user whose browser
// doesn't answer to the extension's id — i.e. either it's genuinely not
// installed, or this isn't Chrome/a Chromium browser at all (chrome.runtime
// is absent either way, same "not-installed" bucket, same message: nothing
// here is Chrome-specific in its own wording). Dismissal is remembered in
// localStorage rather than shown forever, but re-checked (not permanently
// hidden) on every load in case the extension gets installed later — only
// the dismissal is sticky, not a "never ask again."
export function InstallExtensionBanner() {
  const state = useExtensionInstalled();
  const [dismissed, setDismissed] = useState(true); // default true until localStorage is read, avoids a flash

  useEffect(() => {
    setDismissed(localStorage.getItem(DISMISSED_KEY) === "1");
  }, []);

  if (state !== "not-installed" || dismissed || !CHROME_STORE_URL) return null;

  function dismiss() {
    localStorage.setItem(DISMISSED_KEY, "1");
    setDismissed(true);
  }

  return (
    <div className="animate-fade-up flex items-center justify-between gap-4 border-b border-accent/30 bg-accent-dim px-6 py-2.5">
      <p className="text-sm text-chalk">
        <span className="font-bold text-accent">Get the Chrome extension</span> — manage your lineup and waivers right on your
        ESPN roster page, with Auto-Pilot built in.
      </p>
      <div className="flex shrink-0 items-center gap-2">
        <a
          href={CHROME_STORE_URL}
          target="_blank"
          rel="noreferrer"
          className="rounded-full bg-accent px-3.5 py-1.5 text-xs font-bold text-board-deep transition-transform hover:scale-[1.03]"
        >
          Install
        </a>
        <button onClick={dismiss} aria-label="Dismiss" className="text-chalk-dim transition-colors hover:text-chalk">
          <IconClose size={14} />
        </button>
      </div>
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";

export const EXTENSION_ID = process.env.NEXT_PUBLIC_EXTENSION_ID;
export const CHROME_STORE_URL = process.env.NEXT_PUBLIC_CHROME_STORE_URL;

export type ExtensionState = "checking" | "installed" | "not-installed";

// Pings the extension the same way app/(app)/extension/connect/page.tsx
// hands it a real auth token — chrome.runtime.sendMessage to a specific
// extension id. If nobody has that id installed, the callback fires with
// no response and chrome.runtime.lastError set (must be read inside the
// callback or Chrome logs an "Unchecked runtime.lastError" warning); a
// real install responds with { success: true } via the background
// listener's own "fourth-and-long:ping" case.
export function useExtensionInstalled(): ExtensionState {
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

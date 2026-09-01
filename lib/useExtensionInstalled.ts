"use client";

import { useEffect, useState } from "react";

export const EXTENSION_ID = process.env.NEXT_PUBLIC_EXTENSION_ID;
export const CHROME_STORE_URL = process.env.NEXT_PUBLIC_CHROME_STORE_URL;

export type ExtensionState = "checking" | "installed" | "not-installed";

// Whether this visitor's platform could ever install a Chrome extension at
// all, independent of whether this specific one is installed —
// useExtensionInstalled()'s own "not-installed" bucket deliberately also
// covers "not Chromium at all" (see its own comment), which is correct for
// detecting THIS extension but wrong for an ambient "go install it" CTA: a
// user on mobile Safari has no Chrome Web Store to visit no matter what
// they do. No desktop Chromium browser exposes navigator.userAgentData at
// all reliably yet (Safari/Firefox don't), so this leans on a plain
// User-Agent check instead — good enough for "should we even suggest
// this," not used for anything security-sensitive.
export function canInstallChromeExtension(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  // No mobile OS (iOS or Android) can install a desktop Chrome extension —
  // true even for "Chrome" on iOS, which Apple requires to be a WebKit
  // wrapper under the hood with no extension support at all.
  if (/Mobi|Android|iPhone|iPad|iPod/i.test(ua)) return false;
  // Desktop: only an actual Chromium-family browser has a Chrome Web Store
  // to install from. Edge/Opera/Brave all identify as Chromium-based here
  // too (and can genuinely install Chrome extensions), Firefox/Safari
  // don't and are excluded.
  return /Chrome|Chromium|Edg|OPR/i.test(ua);
}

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

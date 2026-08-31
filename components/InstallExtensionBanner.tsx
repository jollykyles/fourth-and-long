"use client";

import { useEffect, useState } from "react";
import { IconClose } from "@/components/icons";
import { useExtensionInstalled, CHROME_STORE_URL } from "@/lib/useExtensionInstalled";

const DISMISSED_KEY = "fourth-and-long:install-banner-dismissed";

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

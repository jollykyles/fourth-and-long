"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import Script from "next/script";

export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

interface TurnstileApi {
  render: (container: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export interface TurnstileHandle {
  // Tokens are single-use and short-lived — callers reset() after every
  // signUp/signInWithPassword attempt (success or failure) rather than
  // trying to reuse one across retries.
  reset: () => void;
}

interface TurnstileProps {
  onToken: (token: string | null) => void;
}

// Mounted by both auth/signup and auth/login — Supabase's Bot and Abuse
// Protection setting (Auth -> Settings), once a secret key is configured
// there, requires this token on signUp AND signInWithPassword, not just
// signup. Renders nothing (and never blocks its caller's form) when
// NEXT_PUBLIC_TURNSTILE_SITE_KEY isn't set, e.g. in an environment where
// Supabase-side bot protection is also off.
// Real bug this component used to have, confirmed via a live user report
// (login page, script failed to load, button stuck disabled with no
// explanation until a manual refresh): next/script's <Script> had no
// onError handler at all, and nothing timed out a load that never fired
// onLoad either (some ad blockers silently drop the request with no error
// event). scriptLoaded just stayed false forever with zero user-facing
// signal — this is the fix, a real error/timeout state with a visible
// retry action.
const LOAD_TIMEOUT_MS = 10000;

export const Turnstile = forwardRef<TurnstileHandle, TurnstileProps>(function Turnstile({ onToken }, ref) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const [scriptLoaded, setScriptLoaded] = useState(false);
  const [scriptError, setScriptError] = useState(false);
  // Appended to the script src on retry — next/script dedupes internally
  // by exact src, so a plain re-render/remount after a failed load would
  // never actually re-request the file. A changing query param makes each
  // retry a genuinely new src, forcing a fresh network attempt.
  const [retryCount, setRetryCount] = useState(0);

  useImperativeHandle(ref, () => ({
    reset: () => {
      if (widgetId.current) window.turnstile?.reset(widgetId.current);
    },
  }));

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || scriptLoaded) return;
    const timeout = setTimeout(() => setScriptError(true), LOAD_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [scriptLoaded, retryCount]);

  useEffect(() => {
    if (!scriptLoaded || !TURNSTILE_SITE_KEY || !containerRef.current || !window.turnstile) return;
    const id = window.turnstile.render(containerRef.current, {
      sitekey: TURNSTILE_SITE_KEY,
      callback: (token: string) => onToken(token),
      "expired-callback": () => onToken(null),
      "error-callback": () => onToken(null),
    });
    widgetId.current = id;
    return () => {
      window.turnstile?.remove(id);
      widgetId.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptLoaded]);

  if (!TURNSTILE_SITE_KEY) return null;

  function retry() {
    setScriptError(false);
    setScriptLoaded(false);
    setRetryCount((n) => n + 1);
  }

  return (
    <>
      <Script
        key={retryCount}
        src={`https://challenges.cloudflare.com/turnstile/v0/api.js${retryCount ? `?retry=${retryCount}` : ""}`}
        async
        defer
        onLoad={() => setScriptLoaded(true)}
        onError={() => setScriptError(true)}
      />
      {scriptError ? (
        <div className="flex items-center gap-2 text-sm text-accent-x">
          <span>Verification failed to load.</span>
          <button type="button" onClick={retry} className="font-medium underline underline-offset-2">
            Retry
          </button>
        </div>
      ) : (
        <div ref={containerRef} />
      )}
    </>
  );
});

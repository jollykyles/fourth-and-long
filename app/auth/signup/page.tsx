"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { AuthShell, authButtonClass, authInputClass } from "@/components/AuthShell";
import { IconCheckCircle, IconLock, IconSpinner } from "@/components/icons";
import { safeNextPath } from "@/lib/auth/nextParam";
import { Turnstile, TURNSTILE_SITE_KEY, type TurnstileHandle } from "@/components/Turnstile";

export default function SignupPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "sent" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const turnstileRef = useRef<TurnstileHandle>(null);
  // null while checking — the form stays hidden rather than briefly
  // flashing open, since the whole point is not letting a signup attempt
  // slip through during that gap.
  const [signupsEnabled, setSignupsEnabled] = useState<boolean | null>(null);
  // See login/page.tsx's identical comment on why window.location directly.
  const [next, setNext] = useState<string | null>(null);
  useEffect(() => {
    setNext(safeNextPath(new URLSearchParams(window.location.search).get("next")));
  }, []);

  useEffect(() => {
    fetch("/api/system/signups-enabled", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => setSignupsEnabled(data.enabled ?? true))
      .catch(() => setSignupsEnabled(true));
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setStatus("loading");
    setErrorMessage("");

    const supabase = createClient();
    const callbackUrl = new URL("/auth/callback", window.location.origin);
    if (next) callbackUrl.searchParams.set("next", next);
    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: callbackUrl.toString(), captchaToken: captchaToken ?? undefined },
    });
    turnstileRef.current?.reset();
    setCaptchaToken(null);

    if (error) {
      setStatus("error");
      setErrorMessage(error.message);
      return;
    }
    setStatus("sent");
  }

  if (status === "sent") {
    return (
      <AuthShell title="Check your email" subtitle="" footer={null}>
        <div className="flex flex-col items-center gap-3 py-2 text-center">
          <IconCheckCircle size={40} className="text-accent-good" />
          <p className="text-sm text-chalk-dim">
            We sent a confirmation link to <span className="text-chalk">{email}</span>. Click it to finish
            creating your account.
          </p>
        </div>
      </AuthShell>
    );
  }

  if (signupsEnabled === null) {
    return <main className="min-h-[calc(100vh-1px)]" />;
  }

  if (!signupsEnabled) {
    return (
      <AuthShell
        title="Signups are closed"
        subtitle=""
        footer={
          <>
            Already have an account?{" "}
            <Link
              href={next ? `/auth/login?next=${encodeURIComponent(next)}` : "/auth/login"}
              className="font-medium text-accent underline underline-offset-2"
            >
              Log in
            </Link>
          </>
        }
      >
        <div className="flex flex-col items-center gap-3 py-2 text-center">
          <IconLock size={32} className="text-chalk-faint" />
          <p className="text-sm text-chalk-dim">4th &amp; Long isn&apos;t open to new accounts right now. Check back soon.</p>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Create your account"
      subtitle="Real ESPN data. Real reasoning. No guessing."
      footer={
        <>
          Already have an account?{" "}
          <Link
            href={next ? `/auth/login?next=${encodeURIComponent(next)}` : "/auth/login"}
            className="font-medium text-accent underline underline-offset-2"
          >
            Log in
          </Link>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Email"
          className={authInputClass()}
        />
        <input
          type="password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password (8+ characters)"
          className={authInputClass()}
        />
        <Turnstile ref={turnstileRef} onToken={setCaptchaToken} />
        {status === "error" && <p className="text-sm text-accent-x">{errorMessage}</p>}
        <button
          type="submit"
          disabled={status === "loading" || (!!TURNSTILE_SITE_KEY && !captchaToken)}
          className={`${authButtonClass()} flex items-center justify-center gap-2`}
        >
          {status === "loading" && <IconSpinner size={14} />}
          {status === "loading" ? "Creating…" : "Create account"}
        </button>
      </form>
    </AuthShell>
  );
}

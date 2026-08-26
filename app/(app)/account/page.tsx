"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { IconSpinner } from "@/components/icons";

// Landing spot for "edit profile"-type actions the account dropdown links
// to — password change and billing, the two things a signed-in user might
// actually need to change about their own account. Deliberately not
// email/name editing: this project has no profile fields beyond what
// Supabase auth itself owns (email, password), so there's nothing else
// real to build a form for yet.
export default function AccountPage() {
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    const supabase = createClient();
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? null));
  }, []);

  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-8 px-6 py-12">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-wide text-chalk">Account</h1>
        {email && <p className="mt-1 text-sm text-chalk-dim">{email}</p>}
      </div>
      <BillingSection />
      <PasswordSection />
    </main>
  );
}

function BillingSection() {
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [error, setError] = useState<string | null>(null);

  async function openPortal() {
    setStatus("loading");
    setError(null);
    try {
      const res = await fetch("/api/billing/portal", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't open billing.");
      window.location.href = data.url;
    } catch (err) {
      setStatus("error");
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-card-lg border border-wire bg-board-raised/50 p-5">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-faint">Subscription</h2>
      <p className="text-sm text-chalk-dim">
        Manage your plan, payment method, or cancel — handled entirely by Stripe&apos;s own billing portal.
      </p>
      {error && (
        <p className="text-sm text-accent-x">
          {error}
          {error.includes("No billing history") && (
            <>
              {" "}
              <a href="/extension/upgrade" className="underline">
                See plans
              </a>
              .
            </>
          )}
        </p>
      )}
      <button
        onClick={openPortal}
        disabled={status === "loading"}
        className="flex w-fit items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-bold text-board-deep transition-colors disabled:opacity-50"
      >
        {status === "loading" && <IconSpinner size={14} />}
        {status === "loading" ? "Opening…" : "Manage billing"}
      </button>
    </section>
  );
}

function PasswordSection() {
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword.length < 8) {
      setStatus("error");
      setError("Password needs to be at least 8 characters.");
      return;
    }
    if (newPassword !== confirm) {
      setStatus("error");
      setError("Passwords don't match.");
      return;
    }
    setStatus("loading");
    setError(null);
    const supabase = createClient();
    const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
    if (updateError) {
      setStatus("error");
      setError(updateError.message);
      return;
    }
    setStatus("success");
    setNewPassword("");
    setConfirm("");
  }

  return (
    <section className="flex flex-col gap-3 rounded-card-lg border border-wire bg-board-raised/50 p-5">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-faint">Change password</h2>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <input
          type="password"
          required
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder="New password"
          className="rounded-card border border-wire bg-board px-3 py-2 text-sm text-chalk"
        />
        <input
          type="password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="Confirm new password"
          className="rounded-card border border-wire bg-board px-3 py-2 text-sm text-chalk"
        />
        {status === "error" && error && <p className="text-sm text-accent-x">{error}</p>}
        {status === "success" && <p className="text-sm text-accent-good">Password updated.</p>}
        <button
          type="submit"
          disabled={status === "loading"}
          className="flex w-fit items-center gap-2 rounded-full bg-board px-4 py-2 text-sm font-bold text-chalk transition-colors disabled:opacity-50"
        >
          {status === "loading" && <IconSpinner size={14} />}
          {status === "loading" ? "Updating…" : "Update password"}
        </button>
      </form>
    </section>
  );
}

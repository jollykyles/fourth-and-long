"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { IconSpinner } from "@/components/icons";

// Landing spot for "edit profile"-type actions the account dropdown links
// to — password, billing, and digest-email preference, the things a
// signed-in user might actually need to change about their own account.
// Deliberately not email/name editing: this project has no other profile
// fields beyond what Supabase auth itself owns (email, password).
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
      <NotificationsSection />
      <PasswordSection />
    </main>
  );
}

function NotificationsSection() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [status, setStatus] = useState<"idle" | "saving" | "error">("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const supabase = createClient();
    supabase.auth.getUser().then(async ({ data }) => {
      if (!data.user) return;
      const { data: profile } = await supabase.from("profiles").select("digest_emails_enabled").eq("id", data.user.id).single();
      setEnabled(profile?.digest_emails_enabled ?? true);
    });
  }, []);

  async function toggle() {
    if (enabled === null) return;
    const next = !enabled;
    setStatus("saving");
    setError(null);
    const supabase = createClient();
    const { data } = await supabase.auth.getUser();
    if (!data.user) return;
    const { error: updateError } = await supabase.from("profiles").update({ digest_emails_enabled: next }).eq("id", data.user.id);
    if (updateError) {
      setStatus("error");
      setError(updateError.message);
      return;
    }
    setEnabled(next);
    setStatus("idle");
  }

  return (
    <section className="flex flex-col gap-3 rounded-card-lg border border-wire bg-board-raised/50 p-5">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-faint">Notifications</h2>
      <div className="flex items-center justify-between gap-4">
        <p className="text-sm text-chalk-dim">
          A daily email summarizing what Auto-Pilot did across your leagues — only sent on days it actually did
          something.
        </p>
        <button
          onClick={toggle}
          disabled={enabled === null || status === "saving"}
          role="switch"
          aria-checked={enabled ?? false}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${enabled ? "bg-accent" : "bg-wire"}`}
        >
          <span
            className={`absolute top-0.5 h-5 w-5 rounded-full bg-board-deep transition-transform ${enabled ? "translate-x-5" : "translate-x-0.5"}`}
          />
        </button>
      </div>
      {status === "error" && error && <p className="text-sm text-accent-x">{error}</p>}
    </section>
  );
}

function BillingSection() {
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  // "active" | "past_due" | "none" | null (loading) — see
  // lib/subscriptions/hasActiveAutopilot.ts's getAutopilotStatus. Only
  // used here to decide whether to show the payment-failed banner below;
  // every other button/behavior on this section is unaffected by it.
  const [subStatus, setSubStatus] = useState<"active" | "past_due" | "none" | null>(null);

  useEffect(() => {
    fetch("/api/subscriptions/autopilot-status")
      .then((res) => res.json())
      .then((data) => setSubStatus(data.status ?? null))
      .catch(() => setSubStatus(null));
  }, []);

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
      {subStatus === "past_due" && (
        <p className="rounded-card border border-accent-x/40 bg-accent-x/10 px-3 py-2 text-sm text-accent-x">
          Your last payment didn&apos;t go through — Auto-Pilot is paused until it&apos;s fixed. Update your card
          below to pick back up right where it left off.
        </p>
      )}
      {/* Real gap found 2026-09-25: a visitor with no subscription at all
          (subStatus "none") used to see the exact same "Manage billing"
          button as an active subscriber — clicking it hit Stripe's portal,
          which fails for someone with no billing history at all, and ONLY
          THEN surfaced a "See plans" link buried inside that error text.
          That was, in practice, the ONLY discoverable path to actually
          buying Auto-Pilot from this whole page. Now shown directly,
          upfront, no error detour required. */}
      {subStatus === "none" ? (
        <>
          <p className="text-sm text-chalk-dim">
            You don&apos;t have an active Auto-Pilot subscription yet — $5/mo or a $20 season pass.
          </p>
          <a
            href="/extension/upgrade"
            className="flex w-fit items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-bold text-board-deep transition-colors"
          >
            🔒 Upgrade to Auto-Pilot
          </a>
        </>
      ) : (
        <>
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
        </>
      )}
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

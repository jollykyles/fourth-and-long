"use client";

import { useEffect, useState } from "react";
import { IconSpinner } from "@/components/icons";

interface AdminLeague {
  id: string;
  user_id: string;
  platform: "sleeper" | "espn";
  league_name: string;
  season: string;
  autopilot_enabled: boolean;
  espn_league_id: string | null;
  espn_team_id: number | null;
  is_active: boolean;
  created_at: string;
}

interface AdminProfile {
  id: string;
  email: string;
  is_admin: boolean;
  autopilot_admin_grant: boolean;
  survivor_access_approved: boolean;
  survivor_access_requested_at: string | null;
  created_at: string;
}

interface Overview {
  leagues: AdminLeague[];
  profiles: AdminProfile[];
  signupsEnabled: boolean;
  seasonPassExpiresAt: string | null;
}

// Not linked from anywhere in the app's nav on purpose — reachable only by
// typing the URL. requireAdmin.ts is the real gate (every /api/admin/*
// route re-checks profiles.is_admin server-side); a hidden URL is just
// avoiding an unnecessary "you can't do anything here" link for everyone
// else, not a substitute for that check.
export default function AdminPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [seasonPassDate, setSeasonPassDate] = useState("");

  function load() {
    fetch("/api/admin/overview", { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Not authorized.");
        return body as Overview;
      })
      .then((body) => {
        setData(body);
        // yyyy-mm-dd, what <input type="date"> expects — sliced rather than
        // reformatted since the ISO string already starts with exactly that.
        setSeasonPassDate(body.seasonPassExpiresAt ? body.seasonPassExpiresAt.slice(0, 10) : "");
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Something went wrong."));
  }

  useEffect(load, []);

  async function saveSeasonPassDate() {
    setBusyId("seasonPassDate");
    try {
      // End of day, not midnight — a Season Pass bought on the cutoff date
      // itself should still count for that whole day.
      const iso = seasonPassDate ? new Date(`${seasonPassDate}T23:59:59Z`).toISOString() : null;
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seasonPassExpiresAt: iso }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed.");
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusyId(null);
    }
  }

  async function toggleLeagueAutopilot(league: AdminLeague) {
    setBusyId(league.id);
    try {
      const res = await fetch(`/api/admin/leagues/${league.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autopilotEnabled: !league.autopilot_enabled }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed.");
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusyId(null);
    }
  }

  async function toggleUserFlag(profile: AdminProfile, field: "isAdmin" | "autopilotAdminGrant" | "survivorAccessApproved") {
    setBusyId(profile.id + field);
    try {
      const current =
        field === "isAdmin" ? profile.is_admin : field === "autopilotAdminGrant" ? profile.autopilot_admin_grant : profile.survivor_access_approved;
      const res = await fetch(`/api/admin/users/${profile.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: !current }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed.");
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusyId(null);
    }
  }

  const [resetSentFor, setResetSentFor] = useState<string | null>(null);

  // Never sets a password directly — sends the user Supabase's own recovery
  // email, same as a self-serve "forgot password" would. See the route's
  // own comment for why an admin never learns/sets the new password itself.
  async function resetPassword(profile: AdminProfile) {
    setBusyId(profile.id + "reset");
    setResetSentFor(null);
    try {
      const res = await fetch(`/api/admin/users/${profile.id}/reset-password`, { method: "POST" });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed.");
      setResetSentFor(profile.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusyId(null);
    }
  }

  async function toggleSignups() {
    if (!data) return;
    setBusyId("signups");
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signupsEnabled: !data.signupsEnabled }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed.");
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusyId(null);
    }
  }

  if (error) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-16 text-center">
        <p className="text-accent-x">{error}</p>
      </main>
    );
  }
  if (!data) {
    return (
      <main className="mx-auto flex max-w-4xl items-center gap-2 px-6 py-16 text-sm text-chalk-dim">
        <IconSpinner size={14} /> Loading…
      </main>
    );
  }

  const emailByUserId = new Map(data.profiles.map((p) => [p.id, p.email]));

  return (
    <main className="animate-fade-up mx-auto flex max-w-4xl flex-col gap-10 px-6 py-12">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-wide text-chalk">ADMIN</h1>
        <p className="mt-1 text-sm text-chalk-dim">
          Manual overrides for entitlement and abuse prevention, alongside real Stripe-backed billing.
        </p>
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-faint">Site settings</h2>
        <div className="flex items-center justify-between rounded-card-lg border border-wire bg-board-raised/50 px-4 py-3.5">
          <div>
            <div className="text-sm font-medium text-chalk">New signups</div>
            <p className="mt-0.5 max-w-md text-xs text-chalk-dim">
              Blocks the signup page&apos;s own form. Does NOT block a direct call to Supabase&apos;s Auth API — for
              that, also disable &quot;Allow new users to sign up&quot; in the Supabase Dashboard (Authentication →
              Sign In / Providers → Email).
            </p>
          </div>
          <button
            onClick={toggleSignups}
            disabled={busyId === "signups"}
            className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold transition-colors disabled:opacity-50 ${
              data.signupsEnabled ? "bg-accent-good text-board-deep" : "bg-accent-x text-board-deep"
            }`}
          >
            {data.signupsEnabled ? "Open" : "Closed"}
          </button>
        </div>
        <div className="flex items-center justify-between gap-4 rounded-card-lg border border-wire bg-board-raised/50 px-4 py-3.5">
          <div>
            <div className="text-sm font-medium text-chalk">Season Pass expires</div>
            <p className="mt-0.5 max-w-md text-xs text-chalk-dim">
              The shared cutoff every $20 Season Pass purchase expires on (adjust each year — real week 18 date
              moves).
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <input
              type="date"
              value={seasonPassDate}
              onChange={(e) => setSeasonPassDate(e.target.value)}
              className="rounded-card border border-wire bg-board px-2 py-1.5 text-sm text-chalk"
            />
            <button
              onClick={saveSeasonPassDate}
              disabled={busyId === "seasonPassDate"}
              className="rounded-full bg-accent px-3 py-1.5 text-xs font-bold text-board-deep transition-colors disabled:opacity-50"
            >
              Save
            </button>
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-faint">Users</h2>
        <ul className="stagger-children flex flex-col gap-2">
          {data.profiles.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 rounded-card-lg border border-wire bg-board-raised/50 px-4 py-3 text-sm transition-colors hover:border-wire-strong">
              <span className="min-w-0 truncate text-chalk">{p.email}</span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  onClick={() => resetPassword(p)}
                  disabled={busyId === p.id + "reset"}
                  className="rounded-full bg-board px-2.5 py-1 text-xs font-medium text-chalk-dim transition-colors hover:text-chalk disabled:opacity-50"
                >
                  {resetSentFor === p.id ? "Reset email sent" : "Reset password"}
                </button>
                <button
                  onClick={() => toggleUserFlag(p, "autopilotAdminGrant")}
                  disabled={busyId === p.id + "autopilotAdminGrant"}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                    p.autopilot_admin_grant ? "bg-accent text-board-deep" : "bg-board text-chalk-dim"
                  }`}
                >
                  Auto-Pilot grant {p.autopilot_admin_grant ? "on" : "off"}
                </button>
                <button
                  onClick={() => toggleUserFlag(p, "survivorAccessApproved")}
                  disabled={busyId === p.id + "survivorAccessApproved"}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                    p.survivor_access_approved ? "bg-accent text-board-deep" : "bg-board text-chalk-dim"
                  }`}
                >
                  Survivor {p.survivor_access_approved ? "on" : "off"}
                </button>
                <button
                  onClick={() => toggleUserFlag(p, "isAdmin")}
                  disabled={busyId === p.id + "isAdmin"}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                    p.is_admin ? "bg-accent text-board-deep" : "bg-board text-chalk-dim"
                  }`}
                >
                  Admin {p.is_admin ? "on" : "off"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {data.profiles.some((p) => p.survivor_access_requested_at && !p.survivor_access_approved) && (
        <section className="flex flex-col gap-3">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-faint">Survivor Pool — pending requests</h2>
          <ul className="stagger-children flex flex-col gap-2">
            {data.profiles
              .filter((p) => p.survivor_access_requested_at && !p.survivor_access_approved)
              .map((p) => (
                <li
                  key={p.id}
                  className="flex items-center justify-between gap-3 rounded-card-lg border border-accent/30 bg-accent-dim px-4 py-3 text-sm"
                >
                  <div className="min-w-0">
                    <div className="truncate text-chalk">{p.email}</div>
                    <div className="mt-0.5 text-xs text-chalk-dim">
                      Requested {new Date(p.survivor_access_requested_at as string).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                    </div>
                  </div>
                  <button
                    onClick={() => toggleUserFlag(p, "survivorAccessApproved")}
                    disabled={busyId === p.id + "survivorAccessApproved"}
                    className="shrink-0 rounded-full bg-accent px-3 py-1.5 text-xs font-bold text-board-deep transition-colors disabled:opacity-50"
                  >
                    Approve
                  </button>
                </li>
              ))}
          </ul>
        </section>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-faint">Leagues</h2>
        <ul className="stagger-children flex flex-col gap-2">
          {data.leagues.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-3 rounded-card-lg border border-wire bg-board-raised/50 px-4 py-3 text-sm transition-colors hover:border-wire-strong">
              <div className="min-w-0">
                <div className="truncate font-medium text-chalk">
                  {l.league_name} <span className="font-normal text-chalk-dim">({l.season})</span>
                </div>
                <div className="mt-0.5 truncate text-xs text-chalk-dim">
                  {emailByUserId.get(l.user_id) ?? l.user_id} · {l.platform}
                  {l.espn_league_id ? ` · espn ${l.espn_league_id} (team ${l.espn_team_id})` : ""}
                </div>
              </div>
              <button
                onClick={() => toggleLeagueAutopilot(l)}
                disabled={busyId === l.id}
                className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                  l.autopilot_enabled ? "bg-accent text-board-deep" : "bg-board text-chalk-dim"
                }`}
              >
                Auto-Pilot {l.autopilot_enabled ? "on" : "off"}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

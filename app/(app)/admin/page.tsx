"use client";

import { useEffect, useState } from "react";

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
  created_at: string;
}

interface Overview {
  leagues: AdminLeague[];
  profiles: AdminProfile[];
  signupsEnabled: boolean;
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

  function load() {
    fetch("/api/admin/overview", { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Not authorized.");
        return body as Overview;
      })
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : "Something went wrong."));
  }

  useEffect(load, []);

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

  async function toggleUserFlag(profile: AdminProfile, field: "isAdmin" | "autopilotAdminGrant") {
    setBusyId(profile.id + field);
    try {
      const current = field === "isAdmin" ? profile.is_admin : profile.autopilot_admin_grant;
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
        <p className="text-red-600">{error}</p>
      </main>
    );
  }
  if (!data) {
    return <main className="mx-auto max-w-4xl px-6 py-16 text-sm text-zinc-500">Loading…</main>;
  }

  const emailByUserId = new Map(data.profiles.map((p) => [p.id, p.email]));

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-10 px-6 py-12">
      <div>
        <h1 className="text-xl font-semibold">Admin</h1>
        <p className="mt-1 text-sm text-zinc-500">
          Manual controls that stand in for real billing (Lemon Squeezy isn&apos;t wired up yet) and abuse
          prevention while this stays invite-only.
        </p>
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Site settings</h2>
        <div className="flex items-center justify-between rounded-md border border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div>
            <div className="text-sm font-medium">New signups</div>
            <p className="mt-0.5 text-xs text-zinc-500">
              Blocks the signup page&apos;s own form. Does NOT block a direct call to Supabase&apos;s Auth API — for
              that, also disable &quot;Allow new users to sign up&quot; in the Supabase Dashboard (Authentication →
              Sign In / Providers → Email).
            </p>
          </div>
          <button
            onClick={toggleSignups}
            disabled={busyId === "signups"}
            className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${
              data.signupsEnabled ? "bg-emerald-600 text-white" : "bg-red-600 text-white"
            }`}
          >
            {data.signupsEnabled ? "Open" : "Closed"}
          </button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Users</h2>
        <ul className="flex flex-col gap-2">
          {data.profiles.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 rounded-md border border-zinc-200 px-4 py-3 text-sm dark:border-zinc-800">
              <span className="min-w-0 truncate">{p.email}</span>
              <div className="flex shrink-0 gap-2">
                <button
                  onClick={() => toggleUserFlag(p, "autopilotAdminGrant")}
                  disabled={busyId === p.id + "autopilotAdminGrant"}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${
                    p.autopilot_admin_grant ? "bg-indigo-600 text-white" : "bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                  }`}
                >
                  Auto-Pilot grant {p.autopilot_admin_grant ? "on" : "off"}
                </button>
                <button
                  onClick={() => toggleUserFlag(p, "isAdmin")}
                  disabled={busyId === p.id + "isAdmin"}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${
                    p.is_admin ? "bg-indigo-600 text-white" : "bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                  }`}
                >
                  Admin {p.is_admin ? "on" : "off"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Leagues</h2>
        <ul className="flex flex-col gap-2">
          {data.leagues.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-3 rounded-md border border-zinc-200 px-4 py-3 text-sm dark:border-zinc-800">
              <div className="min-w-0">
                <div className="truncate font-medium">
                  {l.league_name} <span className="font-normal text-zinc-500">({l.season})</span>
                </div>
                <div className="mt-0.5 truncate text-xs text-zinc-500">
                  {emailByUserId.get(l.user_id) ?? l.user_id} · {l.platform}
                  {l.espn_league_id ? ` · espn ${l.espn_league_id} (team ${l.espn_team_id})` : ""}
                </div>
              </div>
              <button
                onClick={() => toggleLeagueAutopilot(l)}
                disabled={busyId === l.id}
                className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${
                  l.autopilot_enabled ? "bg-indigo-600 text-white" : "bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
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

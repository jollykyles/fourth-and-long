"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";

interface RosterPlayer {
  playerId: string;
  name: string;
  position: string | null;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
}

function DashboardContent() {
  const searchParams = useSearchParams();
  const leagueId = searchParams.get("leagueId");
  const rosterId = searchParams.get("rosterId");

  const [players, setPlayers] = useState<RosterPlayer[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!leagueId || !rosterId) return;
    fetch(`/api/sleeper/leagues/${leagueId}/roster?rosterId=${rosterId}`)
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setPlayers(data.players);
      })
      .catch(() => setError("Couldn't load your roster."));
  }, [leagueId, rosterId]);

  if (!leagueId || !rosterId) {
    return (
      <main className="mx-auto max-w-xl px-6 py-16 text-center">
        <p className="text-zinc-500">No league connected yet.</p>
        <Link href="/leagues/connect" className="mt-4 inline-block text-sm font-medium underline">
          Connect a Sleeper league
        </Link>
      </main>
    );
  }

  if (error) {
    return (
      <main className="mx-auto max-w-xl px-6 py-16 text-center text-red-600">{error}</main>
    );
  }

  const starters = players?.filter((p) => p.isStarter) ?? [];
  const bench = players?.filter((p) => !p.isStarter) ?? [];

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-8 px-6 py-16">
      <h1 className="text-2xl font-semibold">Your roster this week</h1>

      {!players && <p className="text-sm text-zinc-500">Loading…</p>}

      {players && (
        <>
          <RosterSection title="Starters" players={starters} />
          <RosterSection title="Bench" players={bench} />

          {/* Signals pipeline (practice reports, snap trends) and AI reasoning
              aren't wired in yet — that needs Supabase + a production
              Sportradar key + an Anthropic key. Once connected, close-call
              badges and expandable reasoning land here per player. */}
          <div className="rounded-md border border-dashed border-zinc-300 px-4 py-3 text-sm text-zinc-500 dark:border-zinc-700">
            Close-call badges and AI reasoning show up here once the signals
            pipeline is connected — roster data is live already.
          </div>
        </>
      )}
    </main>
  );
}

function RosterSection({ title, players }: { title: string; players: RosterPlayer[] }) {
  if (players.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{title}</h2>
      <ul className="flex flex-col divide-y divide-zinc-200 dark:divide-zinc-800">
        {players.map((p) => (
          <li key={p.playerId} className="flex items-center justify-between py-2 text-sm">
            <span>
              <span className="font-medium">{p.name}</span>
              <span className="ml-2 text-zinc-500">
                {p.position} · {p.team ?? "FA"}
              </span>
            </span>
            {p.injuryStatus && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                {p.injuryStatus}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<main className="px-6 py-16 text-center text-zinc-500">Loading…</main>}>
      <DashboardContent />
    </Suspense>
  );
}

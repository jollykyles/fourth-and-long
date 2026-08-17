"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";

// Common shape both platforms normalize into for display.
interface RosterPlayer {
  playerId: string;
  name: string;
  position: string | null;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
}

function useSleeperRoster(leagueId: string | null, rosterId: string | null) {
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

  return { players, error };
}

function useEspnRoster() {
  const [players, setPlayers] = useState<RosterPlayer[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const raw = sessionStorage.getItem("espnConnection");
    if (!raw) {
      setError("No ESPN league connected in this browser session yet.");
      return;
    }
    const { leagueId, teamId, espnS2, swid } = JSON.parse(raw);

    fetch(`/api/espn/leagues/${leagueId}/roster`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ teamId, espnS2, swid }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (data.error) {
          setError(data.error);
          return;
        }
        // Normalize ESPN's shape into the common RosterPlayer type.
        setPlayers(
          data.players.map(
            (p: {
              name: string;
              position: string;
              proTeamId: number;
              injuryStatus: string | null;
              isStarter: boolean;
            }): RosterPlayer => ({
              playerId: p.name, // ESPN client doesn't expose a stable numeric ID yet — name stands in for now
              name: p.name,
              position: p.position,
              team: null, // proTeamId -> team abbreviation mapping not built yet
              injuryStatus: p.injuryStatus,
              isStarter: p.isStarter,
            })
          )
        );
      })
      .catch(() => setError("Couldn't load your ESPN roster."));
  }, []);

  return { players, error };
}

function DashboardContent() {
  const searchParams = useSearchParams();
  const platform = searchParams.get("platform") ?? "sleeper";
  const leagueId = searchParams.get("leagueId");
  const rosterId = searchParams.get("rosterId");

  const sleeperResult = useSleeperRoster(platform === "sleeper" ? leagueId : null, rosterId);
  const espnResult = useEspnRoster();
  const { players, error } = platform === "espn" ? espnResult : sleeperResult;

  const noLeagueConnected = platform === "sleeper" && (!leagueId || !rosterId);

  if (noLeagueConnected) {
    return (
      <main className="mx-auto max-w-xl px-6 py-16 text-center">
        <p className="text-zinc-500">No league connected yet.</p>
        <Link href="/leagues/connect" className="mt-4 inline-block text-sm font-medium underline">
          Connect a league
        </Link>
      </main>
    );
  }

  if (error) {
    return <main className="mx-auto max-w-xl px-6 py-16 text-center text-red-600">{error}</main>;
  }

  const starters = players?.filter((p) => p.isStarter) ?? [];
  const bench = players?.filter((p) => !p.isStarter) ?? [];

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-8 px-6 py-16">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Your roster this week</h1>
        <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
          {platform === "espn" ? "ESPN" : "Sleeper"}
        </span>
      </div>

      {!players && <p className="text-sm text-zinc-500">Loading…</p>}

      {players && (
        <>
          <RosterSection title="Starters" players={starters} />
          <RosterSection title="Bench" players={bench} />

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
                {p.position} {p.team ? `· ${p.team}` : ""}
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

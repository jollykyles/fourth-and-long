"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface RosterOption {
  rosterId: number;
  ownerId: string | null;
  teamName: string;
  playerCount: number;
}

export default function ConnectLeaguePage() {
  const router = useRouter();
  const [leagueId, setLeagueId] = useState("");
  const [leagueName, setLeagueName] = useState<string | null>(null);
  const [season, setSeason] = useState<string | null>(null);
  const [previousLeagueId, setPreviousLeagueId] = useState<string | null>(null);
  const [rosters, setRosters] = useState<RosterOption[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "saving" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");

  async function findLeague(idToQuery?: string) {
    const id = (idToQuery ?? leagueId).trim();
    if (!id) return;
    setStatus("loading");
    setErrorMessage("");
    try {
      const res = await fetch(`/api/sleeper/leagues/${id}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
      setLeagueId(id);
      setLeagueName(data.leagueName);
      setSeason(data.season);
      setPreviousLeagueId(data.previousLeagueId);
      setRosters(data.rosters);
      setStatus("idle");
    } catch (err) {
      setStatus("error");
      setErrorMessage(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  async function chooseRoster(roster: RosterOption) {
    setStatus("saving");
    setErrorMessage("");
    try {
      const res = await fetch("/api/leagues", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: "sleeper",
          leagueName,
          season,
          sleeperLeagueId: leagueId.trim(),
          sleeperUserId: roster.ownerId,
          sleeperRosterId: roster.rosterId,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't save that league.");
      router.push(`/dashboard?leagueId=${data.id}`);
    } catch (err) {
      setStatus("error");
      setErrorMessage(err instanceof Error ? err.message : "Couldn't save that league.");
    }
  }

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-6 px-6 py-16">
      <div>
        <h1 className="text-2xl font-semibold">Connect your Sleeper league</h1>
        <p className="mt-2 text-sm text-zinc-500">
          Find your league ID in the Sleeper app: League → Settings → the number
          in the URL bar, or share your league and copy it from there.
        </p>
      </div>

      <div className="flex gap-2">
        <input
          value={leagueId}
          onChange={(e) => setLeagueId(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && findLeague()}
          placeholder="e.g. 1129429434162345984"
          className="flex-1 rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
        <button
          onClick={() => findLeague()}
          disabled={status === "loading"}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-zinc-900"
        >
          {status === "loading" ? "Looking…" : "Find league"}
        </button>
      </div>

      {status === "error" && <p className="text-sm text-red-600">{errorMessage}</p>}

      {leagueName && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-zinc-500">
              Which roster is yours in{" "}
              <span className="text-zinc-900 dark:text-zinc-100">
                {leagueName} ({season})
              </span>
              ?
            </h2>
            {previousLeagueId && (
              <button
                onClick={() => findLeague(previousLeagueId)}
                disabled={status === "loading"}
                className="shrink-0 text-xs text-zinc-500 underline hover:text-zinc-700 disabled:opacity-50 dark:hover:text-zinc-300"
              >
                ← View {season ? Number(season) - 1 : "previous"} season
              </button>
            )}
          </div>
          <ul className="flex flex-col gap-2">
            {rosters.map((roster) => (
              <li key={roster.rosterId}>
                <button
                  onClick={() => chooseRoster(roster)}
                  disabled={status === "saving"}
                  className="w-full rounded-md border border-zinc-200 px-4 py-3 text-left text-sm hover:border-zinc-400 disabled:opacity-50 dark:border-zinc-800 dark:hover:border-zinc-600"
                >
                  <span className="font-medium">{roster.teamName}</span>
                  <span className="ml-2 text-zinc-500">{roster.playerCount} players</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </main>
  );
}

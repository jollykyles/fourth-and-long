"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { IconSpinner } from "@/components/icons";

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
    <main className="animate-fade-up mx-auto flex max-w-xl flex-col gap-6 px-6 py-16">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-wide text-chalk">Connect your Sleeper league</h1>
        <p className="mt-2 text-sm text-chalk-dim">
          Find your league ID in the Sleeper app: League → Settings → the number in the URL bar, or share your
          league and copy it from there.
        </p>
      </div>

      <div className="flex gap-2">
        <input
          value={leagueId}
          onChange={(e) => setLeagueId(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && findLeague()}
          placeholder="e.g. 1129429434162345984"
          className="flex-1 rounded-card border border-wire bg-board px-3.5 py-2.5 text-sm text-chalk placeholder:text-chalk-faint outline-none transition-colors focus:border-accent"
        />
        <button
          onClick={() => findLeague()}
          disabled={status === "loading"}
          className="flex items-center justify-center gap-2 rounded-card bg-accent px-4 py-2.5 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 disabled:hover:scale-100"
        >
          {status === "loading" && <IconSpinner size={14} />}
          {status === "loading" ? "Looking…" : "Find league"}
        </button>
      </div>

      {status === "error" && <p className="text-sm text-accent-x">{errorMessage}</p>}

      {leagueName && (
        <div className="animate-fade-up flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-chalk-dim">
              Which roster is yours in <span className="text-chalk">{leagueName} ({season})</span>?
            </h2>
            {previousLeagueId && (
              <button
                onClick={() => findLeague(previousLeagueId)}
                disabled={status === "loading"}
                className="shrink-0 text-xs text-chalk-dim underline underline-offset-2 transition-colors hover:text-chalk disabled:opacity-50"
              >
                ← View {season ? Number(season) - 1 : "previous"} season
              </button>
            )}
          </div>
          <ul className="stagger-children flex flex-col gap-2">
            {rosters.map((roster) => (
              <li key={roster.rosterId}>
                <button
                  onClick={() => chooseRoster(roster)}
                  disabled={status === "saving"}
                  className="w-full rounded-card-lg border border-wire bg-board-raised/50 px-4 py-3 text-left text-sm transition-colors hover:border-accent disabled:opacity-50"
                >
                  <span className="font-medium text-chalk">{roster.teamName}</span>
                  <span className="ml-2 text-chalk-dim">{roster.playerCount} players</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </main>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface TeamOption {
  teamId: number;
  teamName: string;
  playerCount: number;
}

// espn_s2/SWID are real session credentials, so unlike Sleeper's public
// league id they're never carried in a URL — they go straight from this
// form to a POST body, are encrypted server-side (lib/crypto/secretBox.ts)
// before being stored, and are never sent back to the browser again.
export default function ConnectEspnLeaguePage() {
  const router = useRouter();
  const [leagueId, setLeagueId] = useState("");
  const [espnS2, setEspnS2] = useState("");
  const [swid, setSwid] = useState("");
  const [leagueName, setLeagueName] = useState<string | null>(null);
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "saving" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");

  const seasonYear = new Date().getFullYear();

  async function findLeague() {
    if (!leagueId.trim() || !espnS2.trim() || !swid.trim()) return;
    setStatus("loading");
    setErrorMessage("");
    try {
      const res = await fetch(`/api/espn/leagues/${leagueId.trim()}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ espnS2: espnS2.trim(), swid: swid.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
      setLeagueName(data.leagueName);
      setTeams(data.teams);
      setStatus("idle");
    } catch (err) {
      setStatus("error");
      setErrorMessage(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  async function chooseTeam(teamId: number) {
    setStatus("saving");
    setErrorMessage("");
    try {
      const res = await fetch("/api/leagues", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: "espn",
          leagueName,
          season: String(seasonYear),
          espnLeagueId: leagueId.trim(),
          espnTeamId: teamId,
          espnS2: espnS2.trim(),
          espnSwid: swid.trim(),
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
        <h1 className="text-2xl font-semibold">Connect your ESPN league</h1>
        <p className="mt-2 text-sm text-zinc-500">
          ESPN doesn&apos;t offer a real login for apps like this, so it needs
          two values from your own browser session instead of a password.
        </p>
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-zinc-500">
          <li>
            Open{" "}
            <a href="https://fantasy.espn.com" target="_blank" rel="noreferrer" className="underline">
              fantasy.espn.com
            </a>{" "}
            and make sure you&apos;re logged in.
          </li>
          <li>Open your browser&apos;s dev tools → Application (or Storage) → Cookies.</li>
          <li>
            Copy the values for <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">espn_s2</code> and{" "}
            <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">SWID</code>.
          </li>
        </ol>
      </div>

      <div className="flex flex-col gap-3">
        <input
          value={leagueId}
          onChange={(e) => setLeagueId(e.target.value)}
          placeholder="League ID (from your league's URL)"
          className="rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
        <input
          value={espnS2}
          onChange={(e) => setEspnS2(e.target.value)}
          placeholder="espn_s2"
          type="password"
          className="rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
        <input
          value={swid}
          onChange={(e) => setSwid(e.target.value)}
          placeholder="SWID (including the curly braces)"
          type="password"
          className="rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
        <button
          onClick={findLeague}
          disabled={status === "loading"}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-zinc-900"
        >
          {status === "loading" ? "Looking…" : "Find league"}
        </button>
      </div>

      {status === "error" && <p className="text-sm text-red-600">{errorMessage}</p>}

      {leagueName && (
        <div className="flex flex-col gap-3">
          <h2 className="text-sm font-medium text-zinc-500">
            Which team is yours in <span className="text-zinc-900 dark:text-zinc-100">{leagueName}</span>?
          </h2>
          <ul className="flex flex-col gap-2">
            {teams.map((team) => (
              <li key={team.teamId}>
                <button
                  onClick={() => chooseTeam(team.teamId)}
                  disabled={status === "saving"}
                  className="w-full rounded-md border border-zinc-200 px-4 py-3 text-left text-sm hover:border-zinc-400 disabled:opacity-50 dark:border-zinc-800 dark:hover:border-zinc-600"
                >
                  <span className="font-medium">{team.teamName}</span>
                  <span className="ml-2 text-zinc-500">{team.playerCount} players</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </main>
  );
}

"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { parseEspnCookiePaste } from "@/lib/espn/parseCookiePaste";

interface TeamOption {
  teamId: number;
  teamName: string;
  playerCount: number;
}

const CURRENT_YEAR = new Date().getFullYear();
const SEASON_OPTIONS = Array.from({ length: 6 }, (_, i) => CURRENT_YEAR - i);

// espn_s2/SWID are real session credentials, so unlike Sleeper's public
// league id they're never carried in a URL — they go straight from this
// form to a POST body, are encrypted server-side (lib/crypto/secretBox.ts)
// before being stored, and are never sent back to the browser again.
export default function ConnectEspnLeaguePage() {
  const router = useRouter();
  const [leagueId, setLeagueId] = useState("");
  const [seasonYear, setSeasonYear] = useState(CURRENT_YEAR);
  const [cookiePaste, setCookiePaste] = useState("");
  const [leagueName, setLeagueName] = useState<string | null>(null);
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "saving" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");

  const parsed = useMemo(() => parseEspnCookiePaste(cookiePaste), [cookiePaste]);
  const hasCredentials = Boolean(parsed.espnS2 && parsed.swid);

  async function findLeague() {
    if (!leagueId.trim() || !parsed.espnS2 || !parsed.swid) return;
    setStatus("loading");
    setErrorMessage("");
    try {
      const res = await fetch(`/api/espn/leagues/${leagueId.trim()}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ espnS2: parsed.espnS2, swid: parsed.swid, seasonYear }),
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
    if (!parsed.espnS2 || !parsed.swid) return;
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
          espnS2: parsed.espnS2,
          espnSwid: parsed.swid,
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
          ESPN doesn&apos;t offer a real login for apps like this, so it needs a copy
          of two values from your browser instead of a password. It looks fiddly
          the first time, but it&apos;s five short steps and you only do it once.
        </p>

        <ol className="mt-4 list-decimal space-y-3 pl-5 text-sm text-zinc-600 dark:text-zinc-400">
          <li>
            Open{" "}
            <a href="https://fantasy.espn.com" target="_blank" rel="noreferrer" className="font-medium underline">
              fantasy.espn.com
            </a>{" "}
            in another tab and make sure you&apos;re logged in.
          </li>
          <li>
            <span className="font-medium text-zinc-900 dark:text-zinc-100">Open your browser&apos;s dev tools.</span>{" "}
            Right-click anywhere on the ESPN page and choose <b>Inspect</b> (or press{" "}
            <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">F12</code>, or{" "}
            <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">Cmd+Option+I</code> on a Mac).
          </li>
          <li>
            <span className="font-medium text-zinc-900 dark:text-zinc-100">Find the cookie list.</span> In the panel
            that opens, click the tab called{" "}
            <b>Application</b> (Chrome/Edge) or <b>Storage</b> (Firefox/Safari) — if you don&apos;t see it, look for a{" "}
            <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">»</code> to reveal more tabs. Then in the
            left sidebar, open <b>Cookies</b> and click{" "}
            <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">https://fantasy.espn.com</code>.
          </li>
          <li>
            <span className="font-medium text-zinc-900 dark:text-zinc-100">Copy two values.</span> You&apos;ll see a
            table of cookies. Find the row named{" "}
            <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">espn_s2</code>, click into its{" "}
            <b>Value</b> column, select the whole thing (it&apos;s long) and copy it. Do the same for the row named{" "}
            <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">SWID</code> (its value looks like{" "}
            <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">{"{ABC-123-...}"}</code>).
          </li>
          <li>
            <span className="font-medium text-zinc-900 dark:text-zinc-100">Paste both below</span>, one after the
            other, into the one box — order doesn&apos;t matter, and it&apos;s fine if you paste the row label along
            with the value. It&apos;ll confirm below once it finds both.
          </li>
        </ol>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex gap-2">
          <input
            value={leagueId}
            onChange={(e) => setLeagueId(e.target.value)}
            placeholder="League ID (from your league's URL)"
            className="flex-1 rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <select
            value={seasonYear}
            onChange={(e) => setSeasonYear(Number(e.target.value))}
            className="rounded-md border border-zinc-300 bg-transparent px-2 py-2 text-sm dark:border-zinc-700"
          >
            {SEASON_OPTIONS.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>
        <textarea
          value={cookiePaste}
          onChange={(e) => setCookiePaste(e.target.value)}
          placeholder={"Paste the espn_s2 value here, then the SWID value right after it"}
          rows={4}
          className="rounded-md border border-zinc-300 px-3 py-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
        />
        {cookiePaste && (
          <p className={`text-xs ${hasCredentials ? "text-emerald-600" : "text-amber-600"}`}>
            {hasCredentials
              ? "✓ Found both values — you're set."
              : `Still looking for: ${[!parsed.espnS2 && "espn_s2", !parsed.swid && "SWID"].filter(Boolean).join(", ")}`}
          </p>
        )}
        <button
          onClick={findLeague}
          disabled={status === "loading" || !hasCredentials || !leagueId.trim()}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-zinc-900"
        >
          {status === "loading" ? "Looking…" : "Find league"}
        </button>
      </div>

      {status === "error" && <p className="text-sm text-red-600">{errorMessage}</p>}

      {leagueName && (
        <div className="flex flex-col gap-3">
          <h2 className="text-sm font-medium text-zinc-500">
            Which team is yours in <span className="text-zinc-900 dark:text-zinc-100">{leagueName}</span> (
            {seasonYear})?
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

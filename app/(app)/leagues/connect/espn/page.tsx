"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { parseEspnCookiePaste } from "@/lib/espn/parseCookiePaste";
import { IconCheck, IconSpinner } from "@/components/icons";

interface TeamOption {
  teamId: number;
  teamName: string;
  playerCount: number;
}

const CURRENT_YEAR = new Date().getFullYear();
const SEASON_OPTIONS = Array.from({ length: 6 }, (_, i) => CURRENT_YEAR - i);

function Code({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-board px-1.5 py-0.5 text-[0.85em] text-accent">{children}</code>;
}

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
    <main className="animate-fade-up mx-auto flex max-w-xl flex-col gap-6 px-6 py-16">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-wide text-chalk">Connect your ESPN league</h1>
        <p className="mt-2 text-sm text-chalk-dim">
          ESPN doesn&apos;t offer a real login for apps like this, so it needs a copy of two values from your
          browser instead of a password. It looks fiddly the first time, but it&apos;s five short steps and you
          only do it once.
        </p>

        <ol className="mt-4 list-decimal space-y-3 pl-5 text-sm text-chalk-dim marker:text-accent marker:font-semibold">
          <li>
            Open{" "}
            <a href="https://fantasy.espn.com" target="_blank" rel="noreferrer" className="font-medium text-accent underline underline-offset-2">
              fantasy.espn.com
            </a>{" "}
            in another tab and make sure you&apos;re logged in.
          </li>
          <li>
            <span className="font-medium text-chalk">Open your browser&apos;s dev tools.</span> Right-click anywhere
            on the ESPN page and choose <b className="text-chalk">Inspect</b> (or press <Code>F12</Code>, or{" "}
            <Code>Cmd+Option+I</Code> on a Mac).
          </li>
          <li>
            <span className="font-medium text-chalk">Find the cookie list.</span> In the panel that opens, click the
            tab called <b className="text-chalk">Application</b> (Chrome/Edge) or <b className="text-chalk">Storage</b>{" "}
            (Firefox/Safari) — if you don&apos;t see it, look for a <Code>»</Code> to reveal more tabs. Then in the
            left sidebar, open <b className="text-chalk">Cookies</b> and click <Code>https://fantasy.espn.com</Code>.
          </li>
          <li>
            <span className="font-medium text-chalk">Copy two values.</span> You&apos;ll see a table of cookies.
            Find the row named <Code>espn_s2</Code>, click into its <b className="text-chalk">Value</b> column,
            select the whole thing (it&apos;s long) and copy it. Do the same for the row named <Code>SWID</Code> (its
            value looks like <Code>{"{ABC-123-...}"}</Code>).
          </li>
          <li>
            <span className="font-medium text-chalk">Paste both below</span>, one after the other, into the one
            box — order doesn&apos;t matter, and it&apos;s fine if you paste the row label along with the value.
            It&apos;ll confirm below once it finds both.
          </li>
        </ol>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex gap-2">
          <input
            value={leagueId}
            onChange={(e) => setLeagueId(e.target.value)}
            placeholder="League ID (from your league's URL)"
            className="flex-1 rounded-card border border-wire bg-board px-3.5 py-2.5 text-sm text-chalk placeholder:text-chalk-faint outline-none transition-colors focus:border-accent"
          />
          <select
            value={seasonYear}
            onChange={(e) => setSeasonYear(Number(e.target.value))}
            className="rounded-card border border-wire bg-board px-2.5 py-2.5 text-sm text-chalk outline-none transition-colors focus:border-accent"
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
          className="rounded-card border border-wire bg-board px-3.5 py-2.5 font-mono text-xs text-chalk placeholder:text-chalk-faint outline-none transition-colors focus:border-accent"
        />
        {cookiePaste && (
          <p className={`flex items-center gap-1.5 text-xs font-medium ${hasCredentials ? "text-accent-good" : "text-accent"}`}>
            {hasCredentials ? (
              <>
                <IconCheck size={13} /> Found both values — you&apos;re set.
              </>
            ) : (
              `Still looking for: ${[!parsed.espnS2 && "espn_s2", !parsed.swid && "SWID"].filter(Boolean).join(", ")}`
            )}
          </p>
        )}
        <button
          onClick={findLeague}
          disabled={status === "loading" || !hasCredentials || !leagueId.trim()}
          className="flex items-center justify-center gap-2 rounded-card bg-accent px-4 py-2.5 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 disabled:hover:scale-100"
        >
          {status === "loading" && <IconSpinner size={14} />}
          {status === "loading" ? "Looking…" : "Find league"}
        </button>
      </div>

      {status === "error" && <p className="text-sm text-accent-x">{errorMessage}</p>}

      {leagueName && (
        <div className="animate-fade-up flex flex-col gap-3">
          <h2 className="text-sm font-medium text-chalk-dim">
            Which team is yours in <span className="text-chalk">{leagueName}</span> ({seasonYear})?
          </h2>
          <ul className="stagger-children flex flex-col gap-2">
            {teams.map((team) => (
              <li key={team.teamId}>
                <button
                  onClick={() => chooseTeam(team.teamId)}
                  disabled={status === "saving"}
                  className="w-full rounded-card-lg border border-wire bg-board-raised/50 px-4 py-3 text-left text-sm transition-colors hover:border-accent disabled:opacity-50"
                >
                  <span className="font-medium text-chalk">{team.teamName}</span>
                  <span className="ml-2 text-chalk-dim">{team.playerCount} players</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </main>
  );
}

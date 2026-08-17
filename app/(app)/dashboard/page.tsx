"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";

interface RosterPlayer {
  playerId: string;
  sleeperPlayerId: string | null;
  name: string;
  position: string | null;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
  isCloseCall: boolean;
}

interface RosterResponse {
  players: RosterPlayer[];
  signalsSeason: string | null;
  signalsWeek: number | null;
  signalsSeasonType: string | null;
}

interface Recommendation {
  verdict: "start" | "sit" | "flex-toss-up";
  reasoning_markdown: string;
}

interface LeagueSummary {
  id: string;
  platform: "sleeper" | "espn";
  league_name: string;
  season: string;
}

function useLeagues() {
  const [leagues, setLeagues] = useState<LeagueSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/leagues")
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setLeagues(data.leagues);
      })
      .catch(() => setError("Couldn't load your leagues."));
  }, []);

  return { leagues, error };
}

function useRoster(leagueId: string | null) {
  const [roster, setRoster] = useState<RosterResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!leagueId) return;
    setRoster(null);
    setError(null);
    fetch(`/api/leagues/${leagueId}/roster`)
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setRoster(data);
      })
      .catch(() => setError("Couldn't load your roster."));
  }, [leagueId]);

  return { roster, error };
}

function DashboardContent() {
  const searchParams = useSearchParams();
  const preferredLeagueId = searchParams.get("leagueId");

  const { leagues, error: leaguesError } = useLeagues();
  const [activeLeagueId, setActiveLeagueId] = useState<string | null>(null);

  useEffect(() => {
    if (!leagues || leagues.length === 0) return;
    const preferred = preferredLeagueId && leagues.find((l) => l.id === preferredLeagueId);
    setActiveLeagueId(preferred ? preferred.id : leagues[0].id);
  }, [leagues, preferredLeagueId]);

  const { roster, error: rosterError } = useRoster(activeLeagueId);
  const activeLeague = leagues?.find((l) => l.id === activeLeagueId) ?? null;

  if (leaguesError) {
    return <main className="mx-auto max-w-xl px-6 py-16 text-center text-red-600">{leaguesError}</main>;
  }

  if (leagues && leagues.length === 0) {
    return (
      <main className="mx-auto max-w-xl px-6 py-16 text-center">
        <p className="text-zinc-500">No league connected yet.</p>
        <Link href="/leagues/connect" className="mt-4 inline-block text-sm font-medium underline">
          Connect a league
        </Link>
      </main>
    );
  }

  const players = roster?.players ?? null;
  const starters = players?.filter((p) => p.isStarter) ?? [];
  const bench = players?.filter((p) => !p.isStarter) ?? [];
  const currentYear = new Date().getFullYear();
  const isPastSeason = activeLeague ? Number(activeLeague.season) !== currentYear : false;

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-8 px-6 py-16">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">
            {isPastSeason ? `Your ${activeLeague?.season} roster` : "Your roster this week"}
          </h1>
          {activeLeague && (
            <p className="text-sm text-zinc-500">
              {activeLeague.league_name} ({activeLeague.season})
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {leagues && leagues.length > 1 && (
            <select
              value={activeLeagueId ?? ""}
              onChange={(e) => setActiveLeagueId(e.target.value)}
              className="rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700"
            >
              {leagues.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.league_name} ({l.season})
                </option>
              ))}
            </select>
          )}
          {activeLeague && (
            <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
              {activeLeague.platform === "espn" ? "ESPN" : "Sleeper"}
            </span>
          )}
        </div>
      </div>

      {rosterError && <p className="text-sm text-red-600">{rosterError}</p>}
      {!players && !rosterError && <p className="text-sm text-zinc-500">Loading…</p>}

      {players && (
        <>
          <RosterSection
            title="Starters"
            players={starters}
            season={roster?.signalsSeason ?? null}
            seasonType={roster?.signalsSeasonType ?? null}
            week={roster?.signalsWeek ?? null}
          />
          <RosterSection
            title="Bench"
            players={bench}
            season={roster?.signalsSeason ?? null}
            seasonType={roster?.signalsSeasonType ?? null}
            week={roster?.signalsWeek ?? null}
          />

          {!roster?.signalsWeek && (
            <div className="rounded-md border border-dashed border-zinc-300 px-4 py-3 text-sm text-zinc-500 dark:border-zinc-700">
              {isPastSeason
                ? "Close-call reasoning is only tracked for the live season, not past years."
                : "No live signals for the current week yet — check back once the season's underway."}
            </div>
          )}
        </>
      )}
    </main>
  );
}

function RosterSection({
  title,
  players,
  season,
  seasonType,
  week,
}: {
  title: string;
  players: RosterPlayer[];
  season: string | null;
  seasonType: string | null;
  week: number | null;
}) {
  if (players.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{title}</h2>
      <ul className="flex flex-col divide-y divide-zinc-200 dark:divide-zinc-800">
        {players.map((p) => (
          <PlayerRow key={p.playerId} player={p} season={season} seasonType={seasonType} week={week} />
        ))}
      </ul>
    </section>
  );
}

function PlayerRow({
  player,
  season,
  seasonType,
  week,
}: {
  player: RosterPlayer;
  season: string | null;
  seasonType: string | null;
  week: number | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const [recommendation, setRecommendation] = useState<Recommendation | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  async function toggleExpand() {
    if (!expanded && recommendation === undefined && player.sleeperPlayerId && season && seasonType && week) {
      setLoading(true);
      try {
        const res = await fetch(
          `/api/recommendations/${player.sleeperPlayerId}?season=${season}&seasonType=${seasonType}&week=${week}`
        );
        const data = await res.json();
        setRecommendation(data.recommendation ?? null);
      } catch {
        setRecommendation(null);
      } finally {
        setLoading(false);
      }
    }
    setExpanded((e) => !e);
  }

  return (
    <li className="flex flex-col py-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span>
          <span className="font-medium">{player.name}</span>
          <span className="ml-2 text-zinc-500">
            {player.position} {player.team ? `· ${player.team}` : ""}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-2">
          {player.injuryStatus && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">
              {player.injuryStatus}
            </span>
          )}
          {player.isCloseCall && (
            <button
              onClick={toggleExpand}
              className="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-medium text-indigo-700 hover:bg-indigo-200 dark:bg-indigo-950 dark:text-indigo-300"
            >
              Close call {expanded ? "▲" : "▼"}
            </button>
          )}
        </div>
      </div>
      {expanded && (
        <div className="mt-2 rounded-md bg-zinc-50 p-3 text-xs text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
          {loading && "Thinking…"}
          {!loading && recommendation && (
            <>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">
                {recommendation.verdict.replace("-", " ")}
              </p>
              <p className="whitespace-pre-line">{recommendation.reasoning_markdown}</p>
            </>
          )}
          {!loading && recommendation === null && "No reasoning available for this player yet."}
        </div>
      )}
    </li>
  );
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<main className="px-6 py-16 text-center text-zinc-500">Loading…</main>}>
      <DashboardContent />
    </Suspense>
  );
}

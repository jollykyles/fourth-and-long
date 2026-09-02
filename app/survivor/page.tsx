"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { IconSpinner } from "@/components/icons";

interface GameAnalysis {
  id: string;
  home_team: string;
  away_team: string;
  verdict: {
    pickedTeam: string;
    confidence: "very high" | "high" | "medium" | "low";
    reasoning: string;
    citedSignals: string[];
  };
  generated_at: string;
}

interface SurvivorPick {
  id: string;
  week: number;
  team: string;
  entry_label: string;
  result: "pending" | "win" | "loss" | "tie";
  created_at: string;
}

interface SeasonGridCell {
  opponent: string | null;
  isHome: boolean;
  winProbability: number | null;
  source: "market" | "model" | "bye";
}

interface SeasonGridRow {
  season: string;
  grid: Record<string, Record<string, SeasonGridCell>>;
  strategy_narrative: string;
  model: string;
  generated_at: string;
}

type PageState = "checking" | "not_signed_in" | "not_approved" | "request_sent" | "ready";

const DEFAULT_ENTRIES = ["kyle-ortiz-1", "kyle-ortiz-2"];

// Real production crash, confirmed via a live browser console:
// `(game.verdict.citedSignals ?? []).map` threw because a stored row had
// citedSignals as a non-array (Claude returned it as a plain string
// despite the tool schema saying array, for at least one real call) — `??
// []` only guards the missing-key case, not the wrong-type one. Reused
// wherever citedSignals is read so every row (including ones already
// written before lib/claude/generateSurvivorAnalysis.ts's own matching
// fix) renders safely regardless of what shape actually ended up stored.
function citedSignalsOf(game: GameAnalysis): string[] {
  const raw = game.verdict.citedSignals as unknown;
  if (Array.isArray(raw)) return raw.filter((s): s is string => typeof s === "string");
  if (typeof raw === "string") return [raw];
  return [];
}

const CONFIDENCE_RANK: Record<GameAnalysis["verdict"]["confidence"], number> = {
  "very high": 3,
  high: 2,
  medium: 1,
  low: 0,
};

const CONFIDENCE_COLOR: Record<GameAnalysis["verdict"]["confidence"], string> = {
  "very high": "text-accent-good",
  high: "text-accent-good",
  medium: "text-accent",
  low: "text-accent-x",
};

function probColor(p: number | null): string {
  if (p === null) return "text-chalk-faint";
  if (p >= 0.75) return "text-accent-good";
  if (p >= 0.6) return "text-chalk";
  if (p >= 0.5) return "text-accent";
  return "text-accent-x";
}

// Private tool — no nav link anywhere, only reachable at survivor.
// 4thandlong.gg (proxy.ts rewrites the bare subdomain root here) or by
// typing /survivor directly. Real gating happens server-side on every API
// call (lib/auth/requireSurvivorAccess.ts) — this page's own state
// machine below just reflects what those calls report, it isn't the real
// security boundary.
export default function SurvivorPage() {
  const router = useRouter();
  const [state, setState] = useState<PageState>("checking");
  const [games, setGames] = useState<GameAnalysis[] | null>(null);
  const [picks, setPicks] = useState<SurvivorPick[] | null>(null);
  const [season, setSeason] = useState<string | null>(null);
  const [week, setWeek] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyTeam, setBusyTeam] = useState<string | null>(null);
  const [busyPickId, setBusyPickId] = useState<string | null>(null);

  const [activeEntry, setActiveEntry] = useState<string>(DEFAULT_ENTRIES[0]);
  const [customEntries, setCustomEntries] = useState<string[]>([]);
  const [newEntryInput, setNewEntryInput] = useState("");

  const [seasonGrid, setSeasonGrid] = useState<SeasonGridRow | null>(null);
  const [seasonRefreshing, setSeasonRefreshing] = useState(false);
  const [seasonError, setSeasonError] = useState<string | null>(null);
  const [showFullGrid, setShowFullGrid] = useState(false);

  const loadPicks = useCallback(async () => {
    const res = await fetch("/api/survivor/picks");
    if (res.ok) setPicks((await res.json()).picks);
  }, []);

  const loadSeason = useCallback(async () => {
    const res = await fetch("/api/survivor/season");
    if (res.ok) {
      const data = await res.json();
      setSeasonGrid(data.seasonGrid);
    }
  }, []);

  const loadAnalysis = useCallback(async () => {
    const res = await fetch("/api/survivor/analysis");
    if (res.status === 401) {
      router.replace("/auth/login?next=/survivor");
      return;
    }
    if (res.status === 403) {
      setState("not_approved");
      return;
    }
    if (!res.ok) {
      setError("Couldn't load this week's analysis.");
      setState("ready");
      return;
    }
    const data = await res.json();
    setSeason(data.season);
    setWeek(data.week);
    setGames(data.games);
    setState("ready");
    await Promise.all([loadPicks(), loadSeason()]);
  }, [router, loadPicks, loadSeason]);

  useEffect(() => {
    loadAnalysis();
  }, [loadAnalysis]);

  // Every entry that has at least one real pick, plus the two the founder
  // told us they run, plus anything typed into "add entry" this session —
  // entries aren't a separate DB concept, they're just whatever
  // entry_label values exist (see supabase/migrations/0032's own comment
  // on why this stays free text instead of a fixed enum).
  const entries = useMemo(() => {
    const fromPicks = (picks ?? []).map((p) => p.entry_label);
    return Array.from(new Set([...DEFAULT_ENTRIES, ...fromPicks, ...customEntries]));
  }, [picks, customEntries]);

  function addEntry() {
    const label = newEntryInput.trim();
    if (!label) return;
    setCustomEntries((prev) => (prev.includes(label) ? prev : [...prev, label]));
    setActiveEntry(label);
    setNewEntryInput("");
  }

  async function requestAccess() {
    await fetch("/api/survivor/request-access", { method: "POST" });
    setState("request_sent");
  }

  async function refresh() {
    setRefreshing(true);
    setError(null);
    try {
      const res = await fetch("/api/survivor/analysis", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't refresh.");
      await loadAnalysis();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't refresh.");
    } finally {
      setRefreshing(false);
    }
  }

  async function refreshSeason() {
    setSeasonRefreshing(true);
    setSeasonError(null);
    try {
      const usedTeams = (picks ?? []).filter((p) => p.entry_label === activeEntry).map((p) => p.team);
      const res = await fetch("/api/survivor/season", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryLabel: activeEntry, usedTeams }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't generate season outlook.");
      await loadSeason();
    } catch (err) {
      setSeasonError(err instanceof Error ? err.message : "Couldn't generate season outlook.");
    } finally {
      setSeasonRefreshing(false);
    }
  }

  async function makePick(team: string) {
    if (week === null) return;
    setBusyTeam(team);
    setError(null);
    try {
      const res = await fetch("/api/survivor/picks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ week, team, entryLabel: activeEntry }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't record pick.");
      await loadPicks();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't record pick.");
    } finally {
      setBusyTeam(null);
    }
  }

  async function markResult(pickId: string, result: "win" | "loss" | "tie") {
    await fetch("/api/survivor/picks", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pickId, result }),
    });
    await loadPicks();
  }

  async function undoPick(pickId: string) {
    setBusyPickId(pickId);
    try {
      await fetch("/api/survivor/picks", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pickId }),
      });
      await loadPicks();
    } finally {
      setBusyPickId(null);
    }
  }

  const entryPicks = (picks ?? []).filter((p) => p.entry_label === activeEntry);
  const usedTeams = new Set(entryPicks.map((p) => p.team));
  const pickedThisWeek = entryPicks.find((p) => p.week === week);
  const sortedGames = games
    ? [...games].sort((a, b) => CONFIDENCE_RANK[b.verdict.confidence] - CONFIDENCE_RANK[a.verdict.confidence])
    : null;

  // Rank teams by average remaining win probability — a reasonable power
  // ordering that also naturally surfaces good "save for later" teams
  // near the top of the grid.
  const gridTeams = useMemo(() => {
    if (!seasonGrid || !week) return [];
    return Object.entries(seasonGrid.grid)
      .map(([team, weeks]) => {
        const cells = Object.entries(weeks)
          .filter(([w]) => Number(w) >= week)
          .map(([w, cell]) => ({ week: Number(w), ...cell }));
        const probs = cells.map((c) => c.winProbability).filter((p): p is number => p !== null);
        const avg = probs.length > 0 ? probs.reduce((a, b) => a + b, 0) / probs.length : 0;
        return { team, cells, avg };
      })
      .sort((a, b) => b.avg - a.avg);
  }, [seasonGrid, week]);

  if (state === "checking") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-board-deep">
        <IconSpinner size={20} />
      </main>
    );
  }

  if (state === "not_approved" || state === "request_sent") {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-board-deep px-6 text-center">
        <h1 className="font-display text-xl font-extrabold tracking-wide text-chalk">Survivor Pool Advisor</h1>
        {state === "request_sent" ? (
          <p className="max-w-sm text-sm text-chalk-dim">Request sent — you&apos;ll get access once it&apos;s approved.</p>
        ) : (
          <>
            <p className="max-w-sm text-sm text-chalk-dim">This tool is private. Request access and you&apos;ll be let in once approved.</p>
            <button
              onClick={requestAccess}
              className="rounded-full bg-accent px-4 py-2 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02]"
            >
              Request access
            </button>
          </>
        )}
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-6 bg-board-deep px-6 py-10">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-extrabold tracking-wide text-chalk">Survivor Pool Advisor</h1>
          {season && week && <p className="mt-0.5 text-sm text-chalk-dim">{season} season, Week {week}</p>}
        </div>
        <button
          onClick={refresh}
          disabled={refreshing}
          className="flex shrink-0 items-center gap-2 rounded-full bg-board-raised px-3.5 py-1.5 text-xs font-bold text-chalk transition-colors hover:bg-wire disabled:opacity-50"
        >
          {refreshing && <IconSpinner size={12} />}
          {refreshing ? "Refreshing…" : "Refresh this week"}
        </button>
      </header>

      {/* Entry selector — everything below is scoped to whichever entry is
          active, since each entry has a fully independent used-team list. */}
      <div className="flex flex-wrap items-center gap-2">
        {entries.map((label) => (
          <button
            key={label}
            onClick={() => setActiveEntry(label)}
            className={`rounded-full px-3 py-1.5 text-xs font-bold transition-colors ${
              activeEntry === label ? "bg-accent text-board-deep" : "bg-board-raised text-chalk-dim hover:text-chalk"
            }`}
          >
            {label}
          </button>
        ))}
        <div className="flex items-center gap-1.5">
          <input
            value={newEntryInput}
            onChange={(e) => setNewEntryInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addEntry()}
            placeholder="add entry…"
            className="w-28 rounded-full border border-wire bg-board px-3 py-1.5 text-xs text-chalk"
          />
          <button onClick={addEntry} className="rounded-full bg-board-raised px-2.5 py-1.5 text-xs text-chalk-dim hover:text-chalk">
            +
          </button>
        </div>
      </div>

      {error && <p className="rounded-card border border-accent-x/40 bg-accent-x/10 px-3 py-2 text-sm text-accent-x">{error}</p>}

      {pickedThisWeek && (
        <p className="rounded-card border border-accent/30 bg-accent-dim px-3 py-2 text-sm text-chalk">
          {activeEntry} already picked <span className="font-bold text-accent">{pickedThisWeek.team}</span> for Week {week}.
        </p>
      )}

      {/* Season strategy — the actual "should I save the Lions" reasoning,
          weighing this week's pick against the whole remaining schedule
          for this entry's still-available teams. */}
      <section className="flex flex-col gap-3 rounded-card-lg border border-accent/30 bg-accent-dim p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-xs font-extrabold tracking-widest text-accent">SEASON STRATEGY — {activeEntry}</h2>
          <button
            onClick={refreshSeason}
            disabled={seasonRefreshing}
            className="flex shrink-0 items-center gap-2 rounded-full bg-board-raised px-3 py-1 text-xs font-bold text-chalk transition-colors hover:bg-wire disabled:opacity-50"
          >
            {seasonRefreshing && <IconSpinner size={11} />}
            {seasonRefreshing ? "Thinking…" : "Refresh outlook"}
          </button>
        </div>
        {seasonError && <p className="text-sm text-accent-x">{seasonError}</p>}
        {!seasonGrid && !seasonRefreshing && (
          <p className="text-sm text-chalk-dim">No season outlook yet — generate one to see the full-schedule strategy for {activeEntry}.</p>
        )}
        {seasonGrid && <p className="whitespace-pre-line text-sm text-chalk">{seasonGrid.strategy_narrative}</p>}
      </section>

      {sortedGames === null || sortedGames.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-card-lg border border-wire bg-board-raised/50 px-5 py-8 text-center">
          <p className="text-sm text-chalk-dim">No analysis yet for this week.</p>
          <button
            onClick={refresh}
            disabled={refreshing}
            className="rounded-full bg-accent px-4 py-2 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] disabled:opacity-50"
          >
            {refreshing ? "Generating…" : "Generate this week's picks"}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {sortedGames.map((game) => {
            const picked = game.verdict.pickedTeam;
            const alreadyUsed = usedTeams.has(picked);
            const opponent = picked === game.home_team ? game.away_team : game.home_team;
            return (
              <div key={game.id} className="flex flex-col gap-2 rounded-card-lg border border-wire bg-board-raised/50 p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="text-sm text-chalk-dim">
                      {game.away_team} @ {game.home_team}
                    </span>
                    <div className="mt-0.5 flex items-center gap-2">
                      <span className="font-display text-lg font-extrabold text-chalk">{picked}</span>
                      <span className="text-xs text-chalk-dim">over {opponent}</span>
                      <span className={`rounded-full bg-board px-2 py-0.5 text-xs font-bold uppercase ${CONFIDENCE_COLOR[game.verdict.confidence]}`}>
                        {game.verdict.confidence}
                      </span>
                    </div>
                  </div>
                  <button
                    onClick={() => makePick(picked)}
                    disabled={alreadyUsed || busyTeam === picked || !!pickedThisWeek}
                    className="shrink-0 rounded-full bg-accent px-3.5 py-1.5 text-xs font-bold text-board-deep transition-transform hover:scale-[1.03] disabled:cursor-not-allowed disabled:opacity-40"
                    title={alreadyUsed ? `${picked} already used by ${activeEntry}` : undefined}
                  >
                    {busyTeam === picked ? "Saving…" : alreadyUsed ? "Already used" : "Make this pick"}
                  </button>
                </div>
                <p className="text-sm text-chalk">{game.verdict.reasoning}</p>
                <div className="flex flex-wrap gap-1.5">
                  {citedSignalsOf(game).map((s, i) => (
                    <span key={i} className="rounded-full bg-board px-2 py-0.5 text-xs text-chalk-dim">
                      {s}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Full 18-week grid — mirrors the real pool's own tracking-sheet
          shape (one row per team, one column per week), so every team's
          whole remaining schedule is visible at once for real sequencing
          decisions, not just this week's isolated call. */}
      {seasonGrid && week && (
        <section className="flex flex-col gap-2">
          <button
            onClick={() => setShowFullGrid((s) => !s)}
            className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-chalk-faint hover:text-chalk-dim"
          >
            {showFullGrid ? "▾" : "▸"} Full 18-week outlook
          </button>
          {showFullGrid && (
            <div className="overflow-x-auto rounded-card-lg border border-wire bg-board-raised/30">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-wire">
                    <th className="sticky left-0 z-10 bg-board-raised px-2 py-1.5 text-left font-semibold text-chalk-dim">Team</th>
                    {gridTeams[0]?.cells.map((c) => (
                      <th key={c.week} className="min-w-[52px] px-1 py-1.5 text-center font-semibold text-chalk-dim">
                        Wk{c.week}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {gridTeams.map(({ team, cells }) => {
                    const used = usedTeams.has(team);
                    return (
                      <tr key={team} className={`border-b border-wire/50 ${used ? "opacity-35" : ""}`}>
                        <td className="sticky left-0 z-10 bg-board-raised px-2 py-1 font-bold text-chalk">
                          {team}
                          {used && <span className="ml-1 text-[10px] font-normal text-chalk-dim">used</span>}
                        </td>
                        {cells.map((cell) => (
                          <td
                            key={cell.week}
                            className={`px-1 py-1 text-center ${probColor(cell.winProbability)}`}
                            title={cell.opponent ? `${cell.isHome ? "vs" : "@"} ${cell.opponent} (${cell.source})` : "Bye"}
                          >
                            {cell.source === "bye" ? (
                              <span className="text-chalk-faint">bye</span>
                            ) : cell.winProbability !== null ? (
                              `${Math.round(cell.winProbability * 100)}%`
                            ) : (
                              "—"
                            )}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {entryPicks.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-faint">{activeEntry} — pick history</h2>
          <div className="flex flex-col gap-1.5">
            {entryPicks.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-3 rounded-card border border-wire bg-board-raised/40 px-3 py-2 text-sm">
                <span className="text-chalk">
                  Week {p.week} — <span className="font-bold">{p.team}</span>
                </span>
                <div className="flex items-center gap-2">
                  {p.result === "pending" ? (
                    <div className="flex gap-1.5">
                      <button onClick={() => markResult(p.id, "win")} className="rounded-full bg-board px-2 py-0.5 text-xs text-accent-good hover:bg-wire">
                        Won
                      </button>
                      <button onClick={() => markResult(p.id, "tie")} className="rounded-full bg-board px-2 py-0.5 text-xs text-chalk-dim hover:bg-wire">
                        Tied
                      </button>
                      <button onClick={() => markResult(p.id, "loss")} className="rounded-full bg-board px-2 py-0.5 text-xs text-accent-x hover:bg-wire">
                        Lost
                      </button>
                    </div>
                  ) : (
                    <span
                      className={`text-xs font-bold uppercase ${p.result === "win" ? "text-accent-good" : p.result === "tie" ? "text-chalk-dim" : "text-accent-x"}`}
                    >
                      {p.result}
                    </span>
                  )}
                  <button
                    onClick={() => undoPick(p.id)}
                    disabled={busyPickId === p.id}
                    className="rounded-full px-2 py-0.5 text-xs text-chalk-faint underline underline-offset-2 hover:text-chalk-dim disabled:opacity-50"
                  >
                    {busyPickId === p.id ? "…" : "Undo"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}

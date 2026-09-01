import { useEffect, useState } from "react";
import { callBackground } from "@/lib/messages";
import type { MyLeague, LeagueRosterPlayer } from "@/lib/backendApi";

interface RosterResponse {
  leagueName: string;
  players: LeagueRosterPlayer[];
  draftDate: number | null;
}

// team_name is only populated once a real ESPN/Sleeper roster sync has run
// for this league — falls back to the league name alone until then, same
// convention as the web dashboard's TeamSwitcher.tsx.
function teamOptionLabel(l: MyLeague): string {
  const league = `${l.league_name.trim()} (${l.season})`;
  return l.team_name ? `${l.team_name.trim()} · ${league}` : league;
}

function formatDraftDate(epochMs: number): string {
  return new Date(epochMs).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// Lets you check your team from any tab — Sheets, Docs, wherever, not just
// while actually on the ESPN roster page — since this reads from the same
// backend the web dashboard uses (GET /api/leagues/[id]/roster) instead of
// anything espn-interceptor.content.ts caught live off an open ESPN tab.
// Starters only, by design: this is meant for a five-second glance from the
// toolbar, not a full roster management surface — that's what the sidebar
// on the actual ESPN page is for.
export function TeamQuickView() {
  const [leagues, setLeagues] = useState<MyLeague[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [roster, setRoster] = useState<RosterResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    callBackground<{ leagues: MyLeague[] }>({ type: "backend:myLeagues" })
      .then((data) => {
        setLeagues(data.leagues);
        setSelectedId(data.leagues[0]?.id ?? null);
      })
      .catch(() => setError("Couldn't load your leagues."));
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    setRoster(null);
    setError(null);
    callBackground<RosterResponse>({ type: "backend:leagueRoster", leagueId: selectedId })
      .then(setRoster)
      .catch((err) => setError(err instanceof Error ? err.message : "Couldn't load that roster."));
  }, [selectedId]);

  if (leagues === null) return <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>;
  if (leagues.length === 0) return null; // MyLeagues below covers "nothing connected yet"

  const starters = roster?.players.filter((p) => p.isStarter) ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {leagues.length > 1 ? (
        <select
          value={selectedId ?? ""}
          onChange={(e) => setSelectedId(e.target.value)}
          style={{
            width: "100%",
            padding: "6px 8px",
            borderRadius: 6,
            border: "1px solid var(--wire)",
            background: "var(--board-raised)",
            color: "var(--chalk)",
            fontSize: 12,
          }}
        >
          {leagues.map((l) => (
            <option key={l.id} value={l.id}>
              {teamOptionLabel(l)}
            </option>
          ))}
        </select>
      ) : (
        <span style={{ fontSize: 11, color: "var(--chalk-dim)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
          {leagues[0] ? teamOptionLabel(leagues[0]) : ""}
        </span>
      )}

      {error && <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{error}</p>}
      {!error && !roster && <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading roster…</p>}
      {roster?.draftDate && (
        <p style={{ color: "var(--accent-o)", fontSize: 11.5, margin: 0 }}>Draft: {formatDraftDate(roster.draftDate)}</p>
      )}

      {roster && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {starters.map((p, i) => (
            <div
              key={`${p.playerId}-${i}`}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
                padding: "6px 8px",
                borderRadius: 6,
                background: "var(--board-raised)",
                fontSize: 11.5,
              }}
            >
              <span style={{ color: "var(--chalk)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {p.name}
              </span>
              <span style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 4 }}>
                <span style={{ color: "var(--chalk-dim)" }}>
                  {p.position} {p.team ? `· ${p.team}` : ""}
                </span>
                {p.injuryStatus && <span style={{ color: "var(--accent-x)" }}>{p.injuryStatus}</span>}
                {p.isCloseCall && <span style={{ color: "var(--accent-o)" }}>⚠</span>}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

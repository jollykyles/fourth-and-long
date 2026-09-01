import { useEffect, useState } from "react";
import { callBackground } from "@/lib/messages";
import { withTimeout } from "@/lib/withTimeout";
import type { DraftInsightMover, TeamSignalEvent } from "@/lib/backendApi";
import type { SyncedRosterPlayer, ViewingOtherTeam } from "@/lib/useEspnRoster";

const SEASON = String(new Date().getFullYear());

interface InsightsSectionProps {
  rosterPlayers: SyncedRosterPlayer[] | null;
  viewingOtherTeam: ViewingOtherTeam | null;
}

// Two feeds: your own roster's real timestamped signal changes (injury
// status, snap-share swings, close-call status flips — see
// lib/signals/playerSignalEvents.ts for what counts as a real change, never
// a fabricated headline), and league-wide draft-board rank movement
// ("rising stars" worth drafting). Both only ever report real observed
// data (ESPN's own public injuries feed, lib/espn/injuries.ts, as of this
// comment — replaced an earlier Sportradar integration whose trial key
// turned out to have no access to the live season at all), so an empty
// feed here means exactly that: nothing real has happened yet, not that
// something's broken.
export function InsightsSection({ rosterPlayers, viewingOtherTeam }: InsightsSectionProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <section>
        <h3 style={sectionHeaderStyle}>YOUR TEAM</h3>
        {viewingOtherTeam ? (
          <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>
            You&apos;re viewing{" "}
            <span style={{ color: "var(--chalk)", fontWeight: 600 }}>{viewingOtherTeam.teamName ?? "another team"}</span>
            &apos;s roster — open your own team&apos;s page to see this.
          </p>
        ) : (
          <TeamSignalFeed rosterPlayers={rosterPlayers} />
        )}
      </section>
      <section>
        <h3 style={sectionHeaderStyle}>RISING STARS</h3>
        <DraftMoversFeed />
      </section>
    </div>
  );
}

const sectionHeaderStyle = {
  font: "800 12px var(--font-display)",
  letterSpacing: "0.05em",
  color: "var(--accent-o)",
  margin: "0 0 8px",
} as const;

function TeamSignalFeed({ rosterPlayers }: { rosterPlayers: SyncedRosterPlayer[] | null }) {
  const [events, setEvents] = useState<TeamSignalEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (rosterPlayers === null) return;
    const sleeperPlayerIds = rosterPlayers.map((p) => p.sleeperPlayerId).filter((id): id is string => id !== null);
    if (sleeperPlayerIds.length === 0) {
      setEvents([]);
      return;
    }
    withTimeout(
      callBackground<{ events: TeamSignalEvent[] }>({ type: "backend:teamSignalEvents", sleeperPlayerIds, season: SEASON }),
      10000,
      "Couldn't reach 4th & Long's servers."
    )
      .then((data) => setEvents(data.events))
      .catch((err) => setError(err instanceof Error ? err.message : "Something went wrong."));
  }, [rosterPlayers]);

  if (error) return <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{error}</p>;
  if (rosterPlayers === null || events === null) {
    return <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>;
  }
  if (events.length === 0) {
    return (
      <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>
        Nothing to report yet — this fills in as real changes come in for your roster.
      </p>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {events.map((e, i) => (
        <div
          key={`${e.sleeperPlayerId}-${e.metric}-${e.recordedAt}-${i}`}
          style={{
            padding: "9px 12px",
            borderRadius: "var(--radius)",
            background: "var(--board-raised)",
            border: "1px solid var(--wire)",
          }}
        >
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
            <span style={{ color: "var(--chalk)", fontSize: 13, fontWeight: 600 }}>{e.name}</span>
            <span style={{ color: "var(--chalk-dim)", fontSize: 10, flexShrink: 0 }}>{formatTimestamp(e.recordedAt)}</span>
          </div>
          <div style={{ color: "var(--chalk-dim)", fontSize: 11.5, marginTop: 2 }}>
            {e.metricLabel}: {e.previousValue ?? "—"} → <span style={{ color: "var(--accent-o)" }}>{e.newValue}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function DraftMoversFeed() {
  const [movers, setMovers] = useState<DraftInsightMover[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [latestRunAt, setLatestRunAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    withTimeout(
      callBackground<{ movers: DraftInsightMover[]; message?: string; latestRunAt?: string }>({
        type: "backend:draftInsights",
        season: SEASON,
      }),
      10000,
      "Couldn't reach 4th & Long's servers."
    )
      .then((data) => {
        setMovers(data.movers);
        setMessage(data.message ?? null);
        setLatestRunAt(data.latestRunAt ?? null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Something went wrong."));
  }, []);

  if (error) return <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{error}</p>;
  if (movers === null) return <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>;

  if (movers.length === 0) {
    return (
      <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>
        {message ?? "No significant rank movement since the last draft board update."}
      </p>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {latestRunAt && (
        <p style={{ color: "var(--chalk-dim)", fontSize: 10.5, margin: "0 0 2px", fontStyle: "italic" }}>
          As of {formatTimestamp(latestRunAt)}
        </p>
      )}
      {movers.map((m) => (
        <div
          key={m.sleeperPlayerId}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "9px 12px",
            borderRadius: "var(--radius)",
            background: "var(--board-raised)",
            border: "1px solid var(--wire)",
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ color: "var(--chalk)", fontSize: 13, fontWeight: 600 }}>{m.name}</div>
            <div style={{ color: "var(--chalk-dim)", fontSize: 11 }}>
              {m.position} {m.team ? `· ${m.team}` : ""}
            </div>
          </div>
          <div
            style={{
              flexShrink: 0,
              textAlign: "right",
              color: m.delta > 0 ? "var(--accent-o)" : "var(--chalk-dim)",
              fontSize: 12,
              fontWeight: 700,
            }}
          >
            {m.delta > 0 ? "▲" : "▼"} #{m.previousRank} → #{m.currentRank}
          </div>
        </div>
      ))}
    </div>
  );
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

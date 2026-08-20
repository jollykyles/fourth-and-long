import { useEffect, useState } from "react";
import { callBackground } from "@/lib/messages";
import { withTimeout } from "@/lib/withTimeout";
import type { DraftBoardEntry } from "@/lib/backendApi";

const POSITION_ORDER = ["RB", "WR", "TE", "QB"];

const VERDICT_COLOR: Record<string, string> = {
  target: "var(--accent-o)",
  sleeper: "var(--accent-o)",
  watch: "var(--chalk-dim)",
};

const VERDICT_LABEL: Record<string, string> = {
  target: "Target",
  sleeper: "Sleeper",
  watch: "Watch",
};

// Same ranked board that used to only exist as a separate browser tab
// (entrypoints/draftboard/) — embedded here so browsing rankings doesn't
// mean leaving ESPN. That standalone page still exists as a fallback for
// opening from the popup before ever navigating to ESPN, but this is the
// primary way to see it now.
export function DraftBoardSection() {
  const [board, setBoard] = useState<DraftBoardEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    withTimeout(
      callBackground<{ board: DraftBoardEntry[] }>({ type: "backend:draftBoard", season: String(new Date().getFullYear()) }),
      10000,
      "Couldn't reach 4th & Long's servers."
    )
      .then((data) => setBoard(data.board))
      .catch((err) => setError(err instanceof Error ? err.message : "Something went wrong."));
  }, []);

  if (error) return <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{error}</p>;
  if (board === null) return <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>;
  if (board.length === 0) {
    return (
      <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>
        Nothing ranked yet — check back once preseason games start producing real stats.
      </p>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {POSITION_ORDER.map((pos) => {
        const entries = board.filter((p) => p.position === pos);
        if (entries.length === 0) return null;
        return (
          <section key={pos}>
            <h3
              style={{
                font: "800 12px var(--font-display)",
                letterSpacing: "0.05em",
                color: "var(--accent-o)",
                margin: "0 0 8px",
              }}
            >
              {pos}
            </h3>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {entries.map((p) => (
                <PlayerCard key={p.sleeperPlayerId} entry={p} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function PlayerCard({ entry }: { entry: DraftBoardEntry }) {
  return (
    <div
      style={{
        padding: 10,
        borderRadius: "var(--radius)",
        background: "var(--board-raised)",
        border: "1px solid var(--wire)",
        display: "flex",
        flexDirection: "column",
        gap: 4,
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <span style={{ fontWeight: 700, fontSize: 13 }}>
          <span style={{ color: "var(--accent-o)", marginRight: 6 }}>#{entry.rank}</span>
          {entry.name}
        </span>
        {entry.verdict && (
          <span
            style={{
              flexShrink: 0,
              font: "800 10px var(--font-display)",
              letterSpacing: "0.05em",
              textTransform: "uppercase",
              color: VERDICT_COLOR[entry.verdict] ?? "var(--chalk-dim)",
            }}
          >
            {VERDICT_LABEL[entry.verdict] ?? entry.verdict}
          </span>
        )}
      </div>
      <div style={{ color: "var(--chalk-dim)", fontSize: 11 }}>
        {entry.position} {entry.team ? `· ${entry.team}` : ""}
      </div>
      {entry.reasoningMarkdown && (
        <p style={{ margin: "2px 0 0", fontSize: 12, color: "var(--chalk)", lineHeight: 1.5 }}>{entry.reasoningMarkdown}</p>
      )}
    </div>
  );
}

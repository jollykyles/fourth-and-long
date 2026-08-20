import { useEffect, useState } from "react";
import { getTokensCss } from "@/lib/tokens.css";
import { authStorage, type StoredAuth } from "@/lib/authStorage";
import { WEB_APP_URL } from "@/lib/config";
import { callBackground } from "@/lib/messages";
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

export default function App() {
  const [auth, setAuth] = useState<StoredAuth | null | undefined>(undefined);
  const [board, setBoard] = useState<DraftBoardEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    authStorage.getValue().then(setAuth);
    const unwatch = authStorage.watch((value) => setAuth(value));
    return unwatch;
  }, []);

  useEffect(() => {
    if (!auth) return;
    callBackground<{ board: DraftBoardEntry[] }>({
      type: "backend:draftBoard",
      season: String(new Date().getFullYear()),
    })
      .then((data) => setBoard(data.board))
      .catch((err) => setError(err instanceof Error ? err.message : "Something went wrong."));
  }, [auth]);

  return (
    <div style={{ minHeight: "100vh", background: "var(--board)", color: "var(--chalk)" }}>
      <style>{getTokensCss()}</style>
      <style>{`html, body { margin: 0; background: var(--board); font: 14px/1.5 var(--font-body); }`}</style>

      <header
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "22px 32px",
          borderBottom: "1px solid var(--wire)",
        }}
      >
        <svg width="34" height="34" viewBox="0 0 128 128" aria-hidden="true">
          <rect width="128" height="128" rx="26" fill="#12211C" />
          <circle cx="42" cy="64" r="26" fill="none" stroke="#F2A93B" strokeWidth="16" />
          <g stroke="#D65B4A" strokeWidth="16" strokeLinecap="round">
            <line x1="70" y1="38" x2="112" y2="90" />
            <line x1="112" y1="38" x2="70" y2="90" />
          </g>
        </svg>
        <div>
          <div style={{ font: "800 20px var(--font-display)", letterSpacing: "0.03em" }}>DRAFT BOARD</div>
          <div style={{ color: "var(--chalk-dim)", fontSize: 12 }}>
            Ranked by real preseason production and practice signals.
          </div>
        </div>
      </header>

      <main style={{ maxWidth: 1100, margin: "0 auto", padding: "28px 32px 60px" }}>
        {auth === undefined && <p style={{ color: "var(--chalk-dim)" }}>Loading…</p>}

        {auth === null && (
          <div style={{ maxWidth: 420 }}>
            <p style={{ color: "var(--chalk-dim)" }}>Connect your account to see the draft board.</p>
            <a
              href={`${WEB_APP_URL}/extension/connect`}
              target="_blank"
              rel="noreferrer"
              style={{
                display: "inline-block",
                padding: "9px 18px",
                borderRadius: 6,
                background: "var(--accent-o)",
                color: "var(--board)",
                font: "700 13px var(--font-body)",
                textDecoration: "none",
              }}
            >
              Connect account
            </a>
          </div>
        )}

        {auth && error && <p style={{ color: "var(--accent-x)" }}>{error}</p>}

        {auth && !error && board === null && <p style={{ color: "var(--chalk-dim)" }}>Loading draft board…</p>}

        {auth && !error && board !== null && board.length === 0 && (
          <p style={{ color: "var(--chalk-dim)" }}>
            Nothing ranked yet — check back once preseason games start producing real stats.
          </p>
        )}

        {auth && !error && board !== null && board.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 32 }}>
            {POSITION_ORDER.map((pos) => {
              const entries = board.filter((p) => p.position === pos);
              if (entries.length === 0) return null;
              return (
                <section key={pos}>
                  <h2
                    style={{
                      font: "800 15px var(--font-display)",
                      letterSpacing: "0.05em",
                      color: "var(--accent-o)",
                      margin: "0 0 12px",
                    }}
                  >
                    {pos}
                  </h2>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))",
                      gap: 12,
                    }}
                  >
                    {entries.map((p) => (
                      <PlayerCard key={p.sleeperPlayerId} entry={p} />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}

function PlayerCard({ entry }: { entry: DraftBoardEntry }) {
  return (
    <div
      style={{
        padding: 14,
        borderRadius: "var(--radius)",
        background: "var(--board-raised)",
        border: "1px solid var(--wire)",
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <span style={{ fontWeight: 700, fontSize: 14 }}>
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
      <div style={{ color: "var(--chalk-dim)", fontSize: 12 }}>
        {entry.position} {entry.team ? `· ${entry.team}` : ""}
      </div>
      {entry.reasoningMarkdown && (
        <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--chalk)", lineHeight: 1.5 }}>
          {entry.reasoningMarkdown}
        </p>
      )}
    </div>
  );
}

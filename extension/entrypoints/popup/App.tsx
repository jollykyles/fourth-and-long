import { useEffect, useState } from "react";
import { getTokensCss } from "@/lib/tokens.css";
import { authStorage, type StoredAuth } from "@/lib/authStorage";
import { WEB_APP_URL } from "@/lib/config";
import { callBackground } from "@/lib/messages";
import { SleeperConnect } from "@/components/SleeperConnect";
import { MyLeagues } from "@/components/MyLeagues";
import { TeamQuickView } from "@/components/TeamQuickView";

export default function App() {
  const [auth, setAuth] = useState<StoredAuth | null | undefined>(undefined);

  useEffect(() => {
    authStorage.getValue().then(setAuth);
    const unwatch = authStorage.watch((value) => setAuth(value));
    return unwatch;
  }, []);

  return (
    <div
      style={{
        width: 300,
        background: "var(--board)",
        color: "var(--chalk)",
        font: "13px/1.5 var(--font-body)",
      }}
    >
      <style>{getTokensCss()}</style>
      <style>{`html, body { margin: 0; background: var(--board); }`}</style>

      <header
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "16px 18px",
          borderBottom: "1px solid var(--wire)",
        }}
      >
        <svg width="26" height="26" viewBox="0 0 128 128" aria-hidden="true">
          <rect width="128" height="128" rx="26" fill="#12211C" />
          <circle cx="42" cy="64" r="26" fill="none" stroke="#F2A93B" strokeWidth="16" />
          <g stroke="#D65B4A" strokeWidth="16" strokeLinecap="round">
            <line x1="70" y1="38" x2="112" y2="90" />
            <line x1="112" y1="38" x2="70" y2="90" />
          </g>
        </svg>
        <div style={{ font: "800 15px var(--font-display)", letterSpacing: "0.03em" }}>4TH & LONG</div>
      </header>

      <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14 }}>
        {auth === undefined && <p style={{ color: "var(--chalk-dim)", margin: 0 }}>Loading…</p>}

        {auth === null && (
          <>
            <p style={{ margin: 0, color: "var(--chalk-dim)" }}>
              Connect your account to see close-call badges and AI reasoning right on your ESPN or Sleeper
              roster page.
            </p>
            <a
              href={`${WEB_APP_URL}/extension/connect`}
              target="_blank"
              rel="noreferrer"
              style={{
                display: "block",
                textAlign: "center",
                padding: "9px 0",
                borderRadius: 6,
                background: "var(--accent-o)",
                color: "var(--board)",
                font: "700 13px var(--font-body)",
                textDecoration: "none",
              }}
            >
              Connect account
            </a>
          </>
        )}

        {auth && (
          <>
            <p style={{ margin: 0 }}>
              Connected as <span style={{ color: "var(--accent-o)" }}>{auth.email}</span>
            </p>

            <div
              style={{
                padding: "8px 10px",
                borderRadius: 6,
                background: "var(--board-raised)",
                fontSize: 11,
                color: "var(--chalk-dim)",
                lineHeight: 1.4,
              }}
            >
              It&apos;s preseason — most leagues haven&apos;t drafted yet, and close-call reasoning only
              tracks the live regular season. Nothing to flag yet is expected right now, not broken.
            </div>

            <button
              onClick={() => callBackground({ type: "openDraftBoard" }).catch(() => {})}
              style={{
                display: "block",
                width: "100%",
                textAlign: "center",
                padding: "9px 0",
                borderRadius: 6,
                border: "1px solid var(--wire)",
                background: "var(--board-raised)",
                color: "var(--chalk)",
                font: "700 13px var(--font-body)",
                cursor: "pointer",
              }}
            >
              Draft Board
            </button>

            <TeamQuickView />
            <MyLeagues />
            <SleeperConnect />

            <a href={`${WEB_APP_URL}/dashboard`} target="_blank" rel="noreferrer" style={{ color: "var(--chalk-dim)", fontSize: 12 }}>
              Manage account →
            </a>
          </>
        )}
      </div>
    </div>
  );
}

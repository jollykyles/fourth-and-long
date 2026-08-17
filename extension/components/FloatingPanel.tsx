import { useState } from "react";

interface FloatingPanelProps {
  platform: "sleeper" | "espn";
  title?: string;
  children: React.ReactNode;
}

// Anchored bottom-right (see createShadowRootUi's alignment option at each
// content script's call site), collapsed to just the mark by default so it
// never gets in the way of the host site's own UI until clicked.
export function FloatingPanel({ platform, title, children }: FloatingPanelProps) {
  const [open, setOpen] = useState(false);

  return (
    <div
      style={{
        position: "fixed",
        bottom: 16,
        right: 16,
        fontFamily: "var(--font-body)",
        zIndex: 2147483647,
      }}
    >
      {open && (
        <div
          style={{
            marginBottom: 10,
            width: 320,
            maxHeight: "70vh",
            overflowY: "auto",
            borderRadius: "var(--radius)",
            border: "1px solid var(--wire)",
            background: "var(--board)",
            boxShadow: "0 12px 32px rgba(0,0,0,0.4)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "12px 14px",
              borderBottom: "1px solid var(--wire)",
              position: "sticky",
              top: 0,
              background: "var(--board)",
            }}
          >
            <span style={{ font: "800 13px var(--font-display)", letterSpacing: "0.03em", color: "var(--chalk)" }}>
              {platform === "espn" ? "ESPN" : "SLEEPER"} · {title ?? "CLOSE CALLS"}
            </span>
            <button
              onClick={() => setOpen(false)}
              aria-label="Close"
              style={{ background: "none", border: "none", color: "var(--chalk-dim)", cursor: "pointer", fontSize: 16 }}
            >
              ×
            </button>
          </div>
          <div style={{ padding: 12 }}>{children}</div>
        </div>
      )}

      <button
        onClick={() => setOpen((o) => !o)}
        aria-label="Fourth & Long"
        style={{
          width: 44,
          height: 44,
          borderRadius: "50%",
          border: "none",
          background: "var(--board)",
          boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <svg width="24" height="24" viewBox="0 0 128 128" aria-hidden="true">
          <circle cx="42" cy="64" r="26" fill="none" stroke="#F2A93B" strokeWidth="16" />
          <g stroke="#D65B4A" strokeWidth="16" strokeLinecap="round">
            <line x1="70" y1="38" x2="112" y2="90" />
            <line x1="112" y1="38" x2="70" y2="90" />
          </g>
        </svg>
      </button>
    </div>
  );
}

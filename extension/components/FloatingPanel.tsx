import { useState } from "react";
import { IconClose } from "@/components/icons";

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
          className="animate-pop-in"
          style={{
            transformOrigin: "bottom right",
            marginBottom: 10,
            width: 320,
            maxHeight: "70vh",
            overflowY: "auto",
            borderRadius: "var(--radius-lg, 18px)",
            border: "1px solid var(--wire)",
            background: "var(--board)",
            boxShadow: "0 4px 16px rgba(0,0,0,0.45), 0 24px 56px -20px rgba(0,0,0,0.7)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "13px 14px",
              borderBottom: "1px solid var(--wire)",
              position: "sticky",
              top: 0,
              background: "var(--board)",
              backdropFilter: "blur(6px)",
            }}
          >
            <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <BrandMark size={15} />
              <span style={{ font: "800 12.5px var(--font-display)", letterSpacing: "0.04em", color: "var(--chalk)" }}>
                {platform === "espn" ? "ESPN" : "SLEEPER"} · {title ?? "CLOSE CALLS"}
              </span>
            </span>
            <button
              onClick={() => setOpen(false)}
              aria-label="Close"
              style={{
                background: "none",
                border: "none",
                color: "var(--chalk-dim)",
                cursor: "pointer",
                padding: 4,
                borderRadius: 6,
                display: "flex",
                transition: "color 150ms ease, background 150ms ease",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = "var(--chalk)";
                e.currentTarget.style.background = "var(--board-raised)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = "var(--chalk-dim)";
                e.currentTarget.style.background = "none";
              }}
            >
              <IconClose size={15} />
            </button>
          </div>
          <div style={{ padding: 12 }}>{children}</div>
        </div>
      )}

      <button
        onClick={() => setOpen((o) => !o)}
        aria-label="4th & Long"
        className={open ? "" : "animate-glow-pulse"}
        style={{
          width: 46,
          height: 46,
          borderRadius: "50%",
          border: "1px solid var(--wire)",
          background: "var(--board)",
          boxShadow: "0 4px 16px rgba(0,0,0,0.45), 0 10px 28px -10px rgba(0,0,0,0.6)",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          transition: "transform 200ms cubic-bezier(0.34,1.56,0.64,1), border-color 200ms ease",
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.transform = "scale(1.07)";
          e.currentTarget.style.borderColor = "var(--accent-o)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.transform = "scale(1)";
          e.currentTarget.style.borderColor = "var(--wire)";
        }}
      >
        <BrandMark size={24} />
      </button>
    </div>
  );
}

// The existing abstract mark (an amber ring + a rust-red X, read as "the
// 4th-down decision point") kept exactly as designed — just pulled out
// into its own component so both the toggle button and the open panel's
// header can use it at different sizes instead of duplicating the SVG.
function BrandMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" aria-hidden="true">
      <circle cx="42" cy="64" r="26" fill="none" stroke="#F2A93B" strokeWidth="16" />
      <g stroke="#D65B4A" strokeWidth="16" strokeLinecap="round">
        <line x1="70" y1="38" x2="112" y2="90" />
        <line x1="112" y1="38" x2="70" y2="90" />
      </g>
    </svg>
  );
}

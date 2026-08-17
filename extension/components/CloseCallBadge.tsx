interface CloseCallBadgeProps {
  expanded: boolean;
  onToggle: () => void;
}

// Sits inline next to a flagged player's name on the host page. Deliberately
// tiny and quiet at rest — the product's whole pitch is "don't make people
// come somewhere else to check this," so the badge shouldn't fight for
// attention until clicked.
export function CloseCallBadge({ expanded, onToggle }: CloseCallBadgeProps) {
  return (
    <button
      onClick={onToggle}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        padding: "2px 8px",
        marginLeft: 6,
        borderRadius: 999,
        border: "1px solid var(--accent-o)",
        background: expanded ? "var(--accent-o)" : "transparent",
        color: expanded ? "var(--board)" : "var(--accent-o)",
        font: "600 11px var(--font-body)",
        letterSpacing: "0.02em",
        cursor: "pointer",
        lineHeight: 1.4,
      }}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <circle cx="5" cy="5" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      </svg>
      Close call
    </button>
  );
}

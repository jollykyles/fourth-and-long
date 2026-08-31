export type Verdict = "start" | "sit" | "flex-toss-up" | "cannot-play";

interface ReasoningCardProps {
  verdict: Verdict | null;
  reasoningMarkdown: string | null;
  loading: boolean;
  locked?: boolean;
  onUnlock?: () => void;
}

const VERDICT_COLOR: Record<Verdict, string> = {
  start: "var(--accent-o)",
  sit: "var(--accent-x)",
  "flex-toss-up": "var(--chalk-dim)",
  "cannot-play": "var(--accent-x)",
};

const VERDICT_LABEL: Record<Verdict, string> = {
  start: "Start",
  sit: "Sit",
  "flex-toss-up": "Toss-up",
  "cannot-play": "Can't play",
};

// The expanded panel under a CloseCallBadge — a small chalkboard card, not a
// generic tooltip. Reasoning text stays plain and highly legible (system
// font, not the display face) since it's the actual product, not decoration.
export function ReasoningCard({ verdict, reasoningMarkdown, loading, locked, onUnlock }: ReasoningCardProps) {
  return (
    <div
      style={{
        marginTop: 8,
        padding: "12px 14px",
        borderRadius: "var(--radius)",
        background: "var(--board)",
        border: "1px solid var(--wire)",
        maxWidth: 360,
        font: "13px/1.5 var(--font-body)",
        color: "var(--chalk)",
      }}
    >
      {loading && <span style={{ color: "var(--chalk-dim)" }}>Thinking…</span>}

      {!loading && locked && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span style={{ color: "var(--chalk-dim)" }}>Reasoning is a premium feature.</span>
          <button
            onClick={onUnlock}
            style={{
              alignSelf: "flex-start",
              padding: "6px 12px",
              borderRadius: 6,
              border: "none",
              background: "var(--accent-o)",
              color: "var(--board)",
              font: "700 12px var(--font-body)",
              cursor: "pointer",
            }}
          >
            Unlock reasoning
          </button>
        </div>
      )}

      {!loading && !locked && verdict && (
        <>
          <div
            style={{
              font: "800 13px var(--font-display)",
              letterSpacing: "0.04em",
              textTransform: "uppercase",
              color: VERDICT_COLOR[verdict],
              marginBottom: 6,
            }}
          >
            {VERDICT_LABEL[verdict]}
          </div>
          <p style={{ margin: 0, whiteSpace: "pre-line" }}>{reasoningMarkdown}</p>
        </>
      )}

      {!loading && !locked && !verdict && (
        <span style={{ color: "var(--chalk-dim)" }}>No reasoning available for this player yet.</span>
      )}
    </div>
  );
}

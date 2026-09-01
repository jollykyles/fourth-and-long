import { useEffect, useState } from "react";
import { callBackground } from "@/lib/messages";
import { withTimeout } from "@/lib/withTimeout";
import type { AutopilotActivityEntry, MyLeague, WaiverSuggestion, IRSuggestion, SwapDecision, PendingDecision } from "@/lib/backendApi";

interface AutopilotSummarySectionProps {
  leagueId: string;
  teamId: number;
  waiverSuggestions: WaiverSuggestion[] | null;
  irSuggestions: IRSuggestion[] | null;
  swapDecisions: SwapDecision[] | null;
}

// The "at a glance" view this codebase's own backlog flagged as missing
// from the extension (the web dashboard's had a backward-looking
// AutopilotActivitySection for a while — this is the first place either
// app also shows what Auto-Pilot is CURRENTLY poised to do next). Once the
// daily decide cron (app/api/cron/autopilot-decide) has run, "Coming up
// next run" shows the real queued rows from autopilot_pending_decisions,
// each with a real Cancel button — this is the actual review/hold window
// the user asked for, not just a preview. Before decide has run for the
// day (no pending rows yet), this falls back to the same always-live
// preview it always showed, with no cancel button, since nothing's
// actually queued yet to cancel.
export function AutopilotSummarySection({ leagueId, teamId, waiverSuggestions, irSuggestions, swapDecisions }: AutopilotSummarySectionProps) {
  const [myLeagues, setMyLeagues] = useState<MyLeague[] | null>(null);
  const [activity, setActivity] = useState<AutopilotActivityEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingDecision[] | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  useEffect(() => {
    callBackground<{ leagues: MyLeague[] }>({ type: "backend:myLeagues" })
      .then((data) => setMyLeagues(data.leagues))
      .catch(() => setMyLeagues([]));
  }, []);

  const isAutopilotEnabled = (myLeagues ?? []).some(
    (l) => l.platform === "espn" && l.espn_league_id === leagueId && l.espn_team_id === teamId && l.autopilot_enabled
  );

  useEffect(() => {
    if (!isAutopilotEnabled) return;
    withTimeout(
      callBackground<{ entries: AutopilotActivityEntry[] }>({ type: "backend:autopilotActivity", leagueId }),
      10000,
      "Couldn't reach 4th & Long's servers."
    )
      .then((data) => setActivity(data.entries))
      .catch((err) => setError(err instanceof Error ? err.message : "Something went wrong."));
  }, [isAutopilotEnabled, leagueId]);

  useEffect(() => {
    if (!isAutopilotEnabled) return;
    callBackground<{ decisions: PendingDecision[] }>({ type: "backend:pendingDecisions", leagueId })
      .then((data) => setPending(data.decisions))
      .catch(() => setPending([]));
  }, [isAutopilotEnabled, leagueId]);

  if (myLeagues === null || !isAutopilotEnabled) return null;

  async function handleCancel(decisionId: string) {
    setCancellingId(decisionId);
    try {
      await callBackground({ type: "backend:cancelPendingDecision", leagueId, decisionId });
      setPending((prev) => (prev ?? []).filter((d) => d.id !== decisionId));
    } catch {
      // Left in the list — the button's own disabled state clears below and
      // the user can just try again, same recovery as every other
      // optimistic action in this sidebar.
    } finally {
      setCancellingId(null);
    }
  }

  const livePreview = [
    ...(swapDecisions ?? []).map((s) => `Swap in ${s.benchName} for ${s.starterName}`),
    ...(irSuggestions ?? []).map((s) => `Move ${s.benchName} to IR`),
    ...(waiverSuggestions ?? []).map((s) => `Claim ${s.addName}, drop ${s.dropName}`),
  ];

  return (
    <section>
      <h3 style={sectionHeaderStyle}>AUTO-PILOT</h3>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div>
          <p style={cardLabelStyle}>Coming up next run</p>
          {pending === null ? (
            <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>
          ) : pending.length > 0 ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {pending.map((decision) => (
                <div key={decision.id} style={cardStyle}>
                  <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontWeight: 600 }}>{decision.summary}</span>
                    <button
                      type="button"
                      onClick={() => handleCancel(decision.id)}
                      disabled={cancellingId === decision.id}
                      style={cancelButtonStyle}
                    >
                      {cancellingId === decision.id ? "Cancelling…" : "Cancel"}
                    </button>
                  </div>
                  {decision.reason && <div style={{ color: "var(--chalk-dim)", fontSize: 11, marginTop: 2 }}>{decision.reason}</div>}
                </div>
              ))}
            </div>
          ) : livePreview.length === 0 ? (
            <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Nothing queued right now.</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {livePreview.map((line, i) => (
                <div key={i} style={cardStyle}>
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>
        <div>
          <p style={cardLabelStyle}>Recent activity</p>
          {error && <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{error}</p>}
          {!error && activity === null && <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>}
          {!error && activity !== null && activity.length === 0 && (
            <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Nothing yet — this fills in after Auto-Pilot's first run.</p>
          )}
          {!error && activity !== null && activity.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {activity.slice(0, 5).map((entry) => (
                <div key={entry.id} style={cardStyle}>
                  <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ color: entry.resultStatus === "error" ? "var(--accent-x)" : "var(--chalk)", fontWeight: 600 }}>
                      {entry.action}
                    </span>
                    <span style={{ color: "var(--chalk-dim)", fontSize: 10, flexShrink: 0 }}>{formatTimestamp(entry.createdAt)}</span>
                  </div>
                  {entry.reason && <div style={{ color: "var(--chalk-dim)", fontSize: 11, marginTop: 2 }}>{entry.reason}</div>}
                  {entry.errorMessage && <div style={{ color: "var(--accent-x)", fontSize: 11, marginTop: 2 }}>{entry.errorMessage}</div>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

const sectionHeaderStyle = {
  font: "800 12px var(--font-display)",
  letterSpacing: "0.05em",
  color: "var(--accent-o)",
  margin: "0 0 8px",
} as const;

const cardLabelStyle = {
  color: "var(--chalk-dim)",
  fontSize: 10.5,
  letterSpacing: "0.03em",
  textTransform: "uppercase" as const,
  margin: "0 0 6px",
};

const cardStyle = {
  padding: "9px 12px",
  borderRadius: "var(--radius)",
  background: "var(--board-raised)",
  border: "1px solid var(--wire)",
  fontSize: 12,
  color: "var(--chalk)",
};

const cancelButtonStyle = {
  flexShrink: 0,
  padding: "3px 8px",
  borderRadius: "var(--radius)",
  border: "1px solid var(--wire)",
  background: "transparent",
  color: "var(--chalk-dim)",
  fontSize: 10.5,
  cursor: "pointer",
} as const;

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

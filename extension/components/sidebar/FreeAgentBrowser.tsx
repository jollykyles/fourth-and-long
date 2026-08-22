import { useState } from "react";
import { requestFreeAgents } from "@/lib/espnFreeAgents";
import { parseEspnFreeAgents, FREE_AGENT_POSITIONS, type EspnFreeAgent } from "@/lib/espnParse";
import type { SyncedRosterPlayer } from "@/lib/useEspnRoster";

interface FreeAgentBrowserProps {
  leagueId: string;
  espnSeasonId: string;
  scoringPeriodId: number;
  bench: SyncedRosterPlayer[];
  locked: boolean;
  phaseFor: (espnPlayerId: number) => "idle" | "busy" | "success";
  // Player ids with an already-submitted, still-processing ADD claim (from
  // team.pendingTransactions — see espnParse.ts). Without this, a player
  // someone already has a waiver claim in on still shows a live, clickable
  // "Add" button here, since ESPN's free-agent pool itself doesn't remove a
  // player just because a claim is pending against them — the pool only
  // reflects who's actually on a roster right now.
  pendingAddIds: Set<number>;
  // Rotating waiver priority context (see espnParse.ts's EspnParsedRoster)
  // — used only for the advisory in priorityCaution below, never to gate
  // or auto-decide anything. This is deliberately the human-in-the-loop
  // half of waiver reasoning; an unattended version that picks claims on
  // its own is a separate, later step (Auto-Pilot proper).
  waiverRank: number | null;
  leagueSize: number | null;
  isFaabLeague: boolean;
  onAddDrop: (freeAgent: EspnFreeAgent, drop: SyncedRosterPlayer, bidAmount?: number | null) => void;
}

// A claim that succeeds in a rotating-priority (non-FAAB) league typically
// sends you to the back of the waiver order — standard ESPN
// "WAIVERS_TRADITIONAL" behavior (confirmed via acquisitionSettings, see
// espnParse.ts), though the exact before/after rank transition itself
// hasn't been directly captured in a HAR, so this is phrased as "typically"
// rather than asserted as verified fact. Only fires for good priority
// (top third of the league, scaled to actual size rather than a fixed
// cutoff) spent on a widely-passed-on player (<20% owned) — a deliberately
// narrow, advisory-only check: it's the thing worth a second thought before
// spending your best priority, not a judgment on every possible claim.
function priorityCaution(
  percentOwned: number,
  waiverRank: number | null,
  leagueSize: number | null,
  isFaabLeague: boolean
): string | null {
  if (isFaabLeague || waiverRank === null || leagueSize === null) return null;
  const isTopPriority = waiverRank <= Math.ceil(leagueSize / 3);
  if (!isTopPriority || percentOwned >= 20) return null;
  return `You're waiver priority #${waiverRank} of ${leagueSize} — a successful claim typically sends you to the back of the order. This player's only owned in ${percentOwned.toFixed(0)}% of leagues, so make sure they're worth spending it on.`;
}

// Browse-by-position free-agent/waiver pool, confirmed against a real
// captured request/response (see lib/espnFreeAgents.ts) — ESPN's own
// player-search view (kona_player_info), filtered server-side to
// available players only, sorted by percent-owned. Deliberately shows
// ESPN's own ownership%/rank rather than trying to reconcile these against
// this project's own Sleeper-based draft board — that would need matching
// thousands of free-agent names against our own player cache, real
// ambiguity-prone work not attempted here. This is real, unfabricated
// signal on its own (see InsightsSection for why "real data only" matters
// throughout this project), just not cross-referenced with our AI verdicts.
export function FreeAgentBrowser({
  leagueId,
  espnSeasonId,
  scoringPeriodId,
  bench,
  locked,
  phaseFor,
  pendingAddIds,
  waiverRank,
  leagueSize,
  isFaabLeague,
  onAddDrop,
}: FreeAgentBrowserProps) {
  const [positionSlotId, setPositionSlotId] = useState<number | null>(null);
  const [players, setPlayers] = useState<EspnFreeAgent[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [addingPlayer, setAddingPlayer] = useState<EspnFreeAgent | null>(null);
  const [bidValue, setBidValue] = useState("");

  function selectPosition(slotId: number) {
    setPositionSlotId(slotId);
    setPlayers(null);
    setLoadError(null);
    setAddingPlayer(null);
    requestFreeAgents(leagueId, espnSeasonId, scoringPeriodId, slotId)
      .then((data) => setPlayers(parseEspnFreeAgents(data as Parameters<typeof parseEspnFreeAgents>[0])))
      .catch((err) => setLoadError(err instanceof Error ? err.message : "Something went wrong."));
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {FREE_AGENT_POSITIONS.map((p) => (
          <button
            key={p.slotId}
            onClick={() => selectPosition(p.slotId)}
            style={{
              padding: "5px 9px",
              borderRadius: 6,
              border: "none",
              background: positionSlotId === p.slotId ? "var(--accent-o)" : "var(--board-raised)",
              color: positionSlotId === p.slotId ? "var(--board)" : "var(--chalk-dim)",
              font: "700 10.5px var(--font-body)",
              cursor: "pointer",
            }}
          >
            {p.label}
          </button>
        ))}
      </div>

      {loadError && <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{loadError}</p>}
      {positionSlotId !== null && !loadError && players === null && (
        <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>
      )}

      {players !== null && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {players.length === 0 && (
            <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Nobody available at this position.</p>
          )}
          {players.slice(0, 15).map((p) => {
            const phase = phaseFor(p.espnPlayerId);
            const isAdding = addingPlayer?.espnPlayerId === p.espnPlayerId;
            const isPending = pendingAddIds.has(p.espnPlayerId);
            const caution = priorityCaution(p.percentOwned, waiverRank, leagueSize, isFaabLeague);
            return (
              <div
                key={p.espnPlayerId}
                style={{
                  border: `1px solid ${isPending ? "var(--accent-o)" : phase === "success" ? "#7FB8A0" : "var(--wire)"}`,
                  borderRadius: "var(--radius)",
                  background: "var(--board-raised)",
                  padding: "9px 12px",
                  opacity: phase === "busy" ? 0.6 : 1,
                  transition: "border-color 200ms ease",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ color: "var(--chalk)", fontSize: 13, fontWeight: 600 }}>{p.name}</div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 1 }}>
                      <span style={{ color: "var(--chalk-dim)", fontSize: 11 }}>
                        {p.position} {p.team ? `· ${p.team}` : ""} · {p.percentOwned.toFixed(0)}% owned
                      </span>
                      {p.injuryStatus && (
                        <span
                          style={{
                            font: "700 9px var(--font-body)",
                            letterSpacing: "0.04em",
                            color: "var(--accent-x)",
                            border: "1px solid var(--accent-x)",
                            borderRadius: 4,
                            padding: "1px 4px",
                          }}
                        >
                          {p.injuryStatus}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      setAddingPlayer(isAdding ? null : p);
                      setBidValue("");
                    }}
                    disabled={phase !== "idle" || isPending}
                    style={{
                      flexShrink: 0,
                      padding: "5px 10px",
                      borderRadius: 6,
                      border: locked ? "1px solid var(--wire)" : isPending ? "1px solid var(--accent-o)" : "none",
                      background: isPending
                        ? "transparent"
                        : locked
                          ? "transparent"
                          : phase === "success"
                            ? "#7FB8A0"
                            : "var(--accent-o)",
                      color: isPending ? "var(--accent-o)" : locked ? "var(--chalk-dim)" : "var(--board)",
                      font: "700 11px var(--font-body)",
                      cursor: phase === "idle" && !isPending ? "pointer" : "default",
                    }}
                  >
                    {isPending
                      ? "⏳ Pending"
                      : locked
                        ? "🔒 Upgrade"
                        : phase === "busy"
                          ? "Submitting…"
                          : phase === "success"
                            ? "✓ Submitted"
                            : "Add"}
                  </button>
                </div>

                {isAdding && !locked && (
                  <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px dashed var(--wire)" }}>
                    {caution && (
                      <p style={{ fontSize: 11, color: "var(--accent-o)", margin: "0 0 8px", lineHeight: 1.4 }}>
                        ⚠ {caution}
                      </p>
                    )}
                    {isFaabLeague && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
                        <span style={{ fontSize: 11, color: "var(--chalk-dim)" }}>Bid:</span>
                        <input
                          type="number"
                          min={0}
                          placeholder="$"
                          value={bidValue}
                          onChange={(e) => setBidValue(e.target.value)}
                          style={{ width: 48, borderRadius: 6, border: "1px solid var(--wire)", background: "transparent", color: "var(--chalk)", fontSize: 11, padding: "4px 6px" }}
                        />
                      </div>
                    )}
                    <div style={{ fontSize: 11, color: "var(--chalk-dim)", marginBottom: 6 }}>
                      Drop who to make room?
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      {bench.map((b, i) => (
                        <button
                          key={`${b.espnPlayerId}-${i}`}
                          onClick={() => {
                            onAddDrop(p, b, isFaabLeague ? Number(bidValue) || null : null);
                            setAddingPlayer(null);
                            setBidValue("");
                          }}
                          style={{
                            textAlign: "left",
                            padding: "6px 8px",
                            borderRadius: 6,
                            border: "1px solid var(--wire)",
                            background: "transparent",
                            color: "var(--chalk)",
                            fontSize: 11.5,
                            cursor: "pointer",
                          }}
                        >
                          Drop {b.name} <span style={{ color: "var(--chalk-dim)" }}>({b.position})</span>
                        </button>
                      ))}
                      {bench.length === 0 && (
                        <p style={{ color: "var(--chalk-dim)", fontSize: 11, margin: 0 }}>
                          No bench players to drop.
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

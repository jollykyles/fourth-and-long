import { useEffect, useState } from "react";
import { callBackground } from "@/lib/messages";
import { withTimeout } from "@/lib/withTimeout";
import { SyncedRosterPlan } from "@/components/sidebar/SyncedRosterPlan";
import type { DraftPlanSlot } from "@/lib/backendApi";
import type { SyncedRosterPlayer, ViewingOtherTeam } from "@/lib/useEspnRoster";
import type { EmptyStarterSlot, EspnPendingTransaction } from "@/lib/espnParse";

const SEASON = String(new Date().getFullYear());

const VERDICT_COLOR: Record<string, string> = {
  target: "var(--accent-o)",
  sleeper: "#7FB8A0",
  watch: "var(--chalk-dim)",
};

interface DraftPlanSectionProps {
  leagueId: string | null;
  teamId: number | null;
  rosterPlayers: SyncedRosterPlayer[] | null;
  rosterError: string | null;
  scoringPeriodId: number | null;
  espnSeasonId: string | null;
  memberId: string | null;
  emptyStarterSlots: EmptyStarterSlot[];
  leagueName: string | null;
  viewingOtherTeam: ViewingOtherTeam | null;
  waiverRank: number | null;
  pendingTransactions: EspnPendingTransaction[];
  leagueSize: number | null;
  isFaabLeague: boolean;
  onLineupSwap: (updates: Array<{ espnPlayerId: number; lineupSlotId: number }>) => void;
}

// Forks on whether a real ESPN roster exists yet. A non-empty roster means
// the draft already happened — showing 14 empty slots asking the user to
// plan a draft that's over is actively wrong, so that case hands off to
// SyncedRosterPlan (the real roster + real suggestions) instead. The manual
// slot-assignment planner below stays exactly as it was for the genuinely
// pre-draft case (an empty roster).
//
// Checked before anything else: viewingOtherTeam means the URL's teamId
// resolved to a real team that isn't the signed-in user's own (e.g.
// scouting a leaguemate's roster) — see useEspnRoster.ts. Showing
// suggestions or Auto-Pilot for a team the user doesn't own would be a real
// bug, not a style choice, so this branch wins over every other check here.
//
// rosterError is also checked explicitly now, rather than left to fall
// through to ManualDraftPlan by elimination — that fallthrough used to
// silently render the pre-draft planner on a real error (a stale/failed
// fetch showing up as "plan your draft" for a team that already drafted is
// confusing, not graceful).
export function DraftPlanSection({
  leagueId,
  teamId,
  rosterPlayers,
  rosterError,
  scoringPeriodId,
  espnSeasonId,
  memberId,
  emptyStarterSlots,
  leagueName,
  viewingOtherTeam,
  waiverRank,
  pendingTransactions,
  leagueSize,
  isFaabLeague,
  onLineupSwap,
}: DraftPlanSectionProps) {
  if (viewingOtherTeam) {
    return (
      <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>
        You&apos;re viewing{" "}
        <span style={{ color: "var(--chalk)", fontWeight: 600 }}>{viewingOtherTeam.teamName ?? "another team"}</span>&apos;s
        roster, not yours — suggestions and Auto-Pilot only apply to your own team. Open your own team&apos;s page to
        see them.
      </p>
    );
  }
  if (teamId && rosterPlayers === null && rosterError) {
    return <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{rosterError}</p>;
  }
  if (teamId && rosterPlayers === null && !rosterError) {
    return <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading your roster…</p>;
  }
  if (teamId && rosterPlayers !== null && rosterPlayers.length > 0) {
    return (
      <SyncedRosterPlan
        players={rosterPlayers}
        leagueId={leagueId}
        teamId={teamId}
        scoringPeriodId={scoringPeriodId}
        espnSeasonId={espnSeasonId}
        memberId={memberId}
        emptyStarterSlots={emptyStarterSlots}
        leagueName={leagueName}
        waiverRank={waiverRank}
        pendingTransactions={pendingTransactions}
        leagueSize={leagueSize}
        isFaabLeague={isFaabLeague}
        onLineupSwap={onLineupSwap}
      />
    );
  }
  return <ManualDraftPlan leagueId={leagueId} teamId={teamId} />;
}

function ManualDraftPlan({ leagueId, teamId }: { leagueId: string | null; teamId: number | null }) {
  const [slots, setSlots] = useState<DraftPlanSlot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busySlot, setBusySlot] = useState<string | null>(null);

  async function load(resolvedLeagueId: string, resolvedTeamId: number) {
    setError(null);
    try {
      const data = await withTimeout(
        callBackground<{ slots: DraftPlanSlot[] }>({
          type: "backend:draftPlan",
          leagueId: resolvedLeagueId,
          teamId: resolvedTeamId,
          season: SEASON,
        }),
        10000,
        "Couldn't reach 4th & Long's servers."
      );
      setSlots(data.slots);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  useEffect(() => {
    setSlots(null);
    setError(null);
    if (!leagueId || !teamId) return;
    load(leagueId, teamId);
  }, [leagueId, teamId]);

  async function assign(slotLabel: string, sleeperPlayerId: string | null) {
    if (!leagueId || !teamId) return;
    setBusySlot(slotLabel);
    try {
      await withTimeout(
        callBackground({
          type: "backend:assignDraftPlanSlot",
          leagueId,
          teamId,
          season: SEASON,
          slotLabel,
          sleeperPlayerId,
        }),
        10000,
        "Couldn't reach 4th & Long's servers."
      );
      await load(leagueId, teamId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusySlot(null);
    }
  }

  if (!leagueId || !teamId) {
    return (
      <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>
        Open your team&apos;s page on ESPN to see your draft plan.
      </p>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {error && <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{error}</p>}
      {!error && slots === null && <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>}
      {!error &&
        slots !== null &&
        slots.map((slot) => (
          <SlotRow
            key={slot.slotLabel}
            slot={slot}
            busy={busySlot === slot.slotLabel}
            onAssign={(id) => assign(slot.slotLabel, id)}
            onClear={() => assign(slot.slotLabel, null)}
          />
        ))}
    </div>
  );
}

function SlotRow({
  slot,
  busy,
  onAssign,
  onClear,
}: {
  slot: DraftPlanSlot;
  busy: boolean;
  onAssign: (sleeperPlayerId: string) => void;
  onClear: () => void;
}) {
  return (
    <div
      style={{
        border: "1px solid var(--wire)",
        borderRadius: "var(--radius)",
        background: "var(--board-raised)",
        padding: "10px 12px",
        opacity: busy ? 0.6 : 1,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ font: "700 11px var(--font-body)", color: "var(--chalk-dim)", letterSpacing: "0.04em" }}>
          {slot.slotLabel}
        </span>
        {slot.player && (
          <button
            onClick={onClear}
            disabled={busy}
            aria-label={`Clear ${slot.slotLabel}`}
            style={{ background: "none", border: "none", color: "var(--chalk-dim)", cursor: "pointer", fontSize: 13 }}
          >
            ×
          </button>
        )}
      </div>

      {slot.player ? (
        <div style={{ marginTop: 4 }}>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
            <span style={{ color: "var(--chalk)", fontSize: 13, fontWeight: 600 }}>{slot.player.name}</span>
            {slot.player.currentRank !== null && (
              <span style={{ color: "var(--chalk-dim)", fontSize: 11 }}>#{slot.player.currentRank}</span>
            )}
          </div>
          <div style={{ color: "var(--chalk-dim)", fontSize: 11, marginTop: 1 }}>
            {slot.player.position} {slot.player.team ? `· ${slot.player.team}` : ""}
          </div>
          {slot.trending === "up" && (
            <div style={{ color: "var(--accent-o)", fontSize: 11, marginTop: 4, fontWeight: 700 }}>
              ▲ trending up since you planned them (was #{slot.baselineRank})
            </div>
          )}
          {slot.trending === "down" && (
            <div style={{ color: "var(--chalk-dim)", fontSize: 11, marginTop: 4 }}>
              ▼ slipped since you planned them (was #{slot.baselineRank})
            </div>
          )}
        </div>
      ) : (
        <div style={{ color: "var(--chalk-dim)", fontSize: 12, marginTop: 4, fontStyle: "italic" }}>Empty</div>
      )}

      {slot.suggestion && (
        <div
          style={{
            marginTop: 8,
            paddingTop: 8,
            borderTop: "1px dashed var(--wire)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 11, color: "var(--chalk-dim)" }}>
              {slot.player ? "Consider swapping in" : "Suggested"}
            </div>
            <div style={{ fontSize: 12, color: "var(--chalk)", overflow: "hidden", textOverflow: "ellipsis" }}>
              <span style={{ color: VERDICT_COLOR[slot.suggestion.verdict] ?? "var(--chalk)" }}>
                #{slot.suggestion.rank}
              </span>{" "}
              {slot.suggestion.name}
              {slot.suggestion.team ? ` · ${slot.suggestion.team}` : ""}
            </div>
          </div>
          <button
            onClick={() => onAssign(slot.suggestion!.sleeperPlayerId)}
            disabled={busy}
            style={{
              flexShrink: 0,
              padding: "5px 10px",
              borderRadius: 6,
              border: "none",
              background: "var(--accent-o)",
              color: "var(--board)",
              font: "700 11px var(--font-body)",
              cursor: "pointer",
            }}
          >
            {slot.player ? "Swap" : "Add"}
          </button>
        </div>
      )}
    </div>
  );
}

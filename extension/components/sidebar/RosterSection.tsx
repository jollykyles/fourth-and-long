import { RosterPanelList } from "@/components/RosterPanelList";
import type { SyncedRosterPlayer, ViewingOtherTeam } from "@/lib/useEspnRoster";

interface RosterSectionProps {
  teamId: number | null;
  players: SyncedRosterPlayer[] | null;
  season: string | null;
  seasonType: string | null;
  week: number | null;
  error: string | null;
  viewingOtherTeam: ViewingOtherTeam | null;
  onPlanDraft: () => void;
}

// Purely presentational — the actual fetch lives in useEspnRoster, owned by
// Sidebar so it survives switching tabs (see that file for why).
export function RosterSection({ teamId, players, season, seasonType, week, error, viewingOtherTeam, onPlanDraft }: RosterSectionProps) {
  if (!teamId) {
    return (
      <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>
        Open your team&apos;s roster page on ESPN to see this.
      </p>
    );
  }

  // players staying null forever (not an error, just never populated) is
  // exactly what happens when viewingOtherTeam is set — without this check
  // that reads as a stuck "Loading…" instead of the accurate "this isn't
  // your team" explanation.
  if (viewingOtherTeam) {
    return (
      <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>
        You&apos;re viewing{" "}
        <span style={{ color: "var(--chalk)", fontWeight: 600 }}>{viewingOtherTeam.teamName ?? "another team"}</span>&apos;s
        roster, not yours.
      </p>
    );
  }

  return (
    <>
      {error && <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{error}</p>}
      {!error && players === null && <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>}
      {!error && players !== null && (
        <RosterPanelList players={players} season={season} seasonType={seasonType} week={week} onPlanDraft={onPlanDraft} />
      )}
    </>
  );
}

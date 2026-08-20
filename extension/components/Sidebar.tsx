import { useEffect, useState } from "react";
import { useEspnUrlParam } from "@/lib/useEspnUrlParam";
import { useEspnRoster } from "@/lib/useEspnRoster";
import { RosterSection } from "@/components/sidebar/RosterSection";
import { DraftPlanSection } from "@/components/sidebar/DraftPlanSection";
import { DraftBoardSection } from "@/components/sidebar/DraftBoardSection";
import { InsightsSection } from "@/components/sidebar/InsightsSection";
import { AutopilotPrompt } from "@/components/AutopilotPrompt";

const SEASON = String(new Date().getFullYear());

type Tab = "roster" | "plan" | "board" | "insights";

const OPEN_KEY = "fourth-and-long:sidebar-open";
const TAB_KEY = "fourth-and-long:sidebar-tab";

function isTab(value: string | null): value is Tab {
  return value === "roster" || value === "plan" || value === "board" || value === "insights";
}

// One persistent, full-height on-page surface for everything the extension
// does — replaces what used to be three separate surfaces (a small anchored
// popup for roster close-calls, a second edge-tab drawer just for the draft
// plan, and the draft board opening in its own browser tab). All of it
// lives behind the same bottom-right trigger now, tabbed internally, so it
// reads as one product built into ESPN rather than a handful of bolted-on
// widgets.
export function Sidebar() {
  // Backed by sessionStorage (survives a reload, clears when the tab
  // closes) rather than plain useState — SyncedRosterPlan triggers a real
  // location.reload() after a lineup write goes through, since that's the
  // only way the actual ESPN page (whose own React state this extension
  // never touches) picks up the change. Without this, that reload would
  // always dump the user back on a closed panel instead of back where they
  // were.
  const [open, setOpen] = useState(() => sessionStorage.getItem(OPEN_KEY) === "1");
  const [tab, setTab] = useState<Tab>(() => {
    const stored = sessionStorage.getItem(TAB_KEY);
    return isTab(stored) ? stored : "roster";
  });
  useEffect(() => sessionStorage.setItem(OPEN_KEY, open ? "1" : "0"), [open]);
  useEffect(() => sessionStorage.setItem(TAB_KEY, tab), [tab]);

  const leagueId = useEspnUrlParam("leagueId");
  const teamIdParam = useEspnUrlParam("teamId");
  const teamId = teamIdParam ? Number(teamIdParam) : null;
  const roster = useEspnRoster(teamId);
  const hasDrafted = roster.players !== null && roster.players.length > 0;

  const tabs: { key: Tab; label: string }[] = [
    { key: "roster", label: "Roster" },
    { key: "plan", label: hasDrafted ? "My Team" : "Draft Plan" },
    { key: "board", label: "Draft Board" },
    { key: "insights", label: "Insights" },
  ];

  return (
    <>
      {leagueId && teamId && roster.players !== null && !roster.viewingOtherTeam && (
        <AutopilotPrompt
          leagueId={leagueId}
          teamId={teamId}
          teamName={roster.teamName}
          leagueName={roster.leagueName}
          season={SEASON}
        />
      )}

      <button
        onClick={() => setOpen((o) => !o)}
        aria-label="4th & Long"
        style={{
          position: "fixed",
          bottom: 16,
          right: 16,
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
          zIndex: 2147483647,
          fontFamily: "var(--font-body)",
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

      <div
        style={{
          position: "fixed",
          top: 0,
          right: 0,
          height: "100vh",
          width: 400,
          maxWidth: "92vw",
          background: "var(--board)",
          borderLeft: "1px solid var(--wire)",
          boxShadow: "-8px 0 32px rgba(0,0,0,0.45)",
          zIndex: 2147483646,
          transform: open ? "translateX(0)" : "translateX(100%)",
          transition: "transform 220ms ease",
          display: "flex",
          flexDirection: "column",
          fontFamily: "var(--font-body)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "16px 18px 0",
          }}
        >
          <div style={{ font: "800 15px var(--font-display)", letterSpacing: "0.03em", color: "var(--chalk)" }}>
            4TH &amp; LONG
          </div>
          <button
            onClick={() => setOpen(false)}
            aria-label="Close"
            style={{ background: "none", border: "none", color: "var(--chalk-dim)", cursor: "pointer", fontSize: 18 }}
          >
            ×
          </button>
        </div>

        <div
          style={{
            display: "flex",
            gap: 4,
            padding: "14px 18px",
            borderBottom: "1px solid var(--wire)",
          }}
        >
          {tabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              style={{
                flex: 1,
                padding: "7px 4px",
                borderRadius: 6,
                border: "none",
                background: tab === t.key ? "var(--accent-o)" : "transparent",
                color: tab === t.key ? "var(--board)" : "var(--chalk-dim)",
                font: "700 10.5px var(--font-body)",
                letterSpacing: "0.02em",
                cursor: "pointer",
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: 14 }}>
          {tab === "roster" && (
            <RosterSection
              teamId={teamId}
              players={roster.players}
              season={roster.season}
              seasonType={roster.seasonType}
              week={roster.week}
              error={roster.error}
              viewingOtherTeam={roster.viewingOtherTeam}
              onPlanDraft={() => setTab("board")}
            />
          )}
          {tab === "plan" && (
            <DraftPlanSection
              leagueId={leagueId}
              teamId={teamId}
              rosterPlayers={roster.players}
              rosterError={roster.error}
              scoringPeriodId={roster.scoringPeriodId}
              espnSeasonId={roster.espnSeasonId}
              memberId={roster.memberId}
              emptyStarterSlots={roster.emptyStarterSlots}
              leagueName={roster.leagueName}
              viewingOtherTeam={roster.viewingOtherTeam}
              waiverRank={roster.waiverRank}
              pendingTransactions={roster.pendingTransactions}
              leagueSize={roster.leagueSize}
              isFaabLeague={roster.isFaabLeague}
              onLineupSwap={roster.applyLineupSwap}
            />
          )}
          {tab === "board" && <DraftBoardSection />}
          {tab === "insights" && (
            <InsightsSection rosterPlayers={roster.players} viewingOtherTeam={roster.viewingOtherTeam} />
          )}
        </div>
      </div>
    </>
  );
}

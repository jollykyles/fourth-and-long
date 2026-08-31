import { useEffect, useState } from "react";
import { useEspnUrlParam } from "@/lib/useEspnUrlParam";
import { useEspnRoster } from "@/lib/useEspnRoster";
import { RosterSection } from "@/components/sidebar/RosterSection";
import { DraftPlanSection } from "@/components/sidebar/DraftPlanSection";
import { DraftBoardSection } from "@/components/sidebar/DraftBoardSection";
import { InsightsSection } from "@/components/sidebar/InsightsSection";
import { AutopilotPrompt } from "@/components/AutopilotPrompt";
import { ConnectTeamPrompt } from "@/components/ConnectTeamPrompt";
import { ExtensionAccountMenu } from "@/components/ExtensionAccountMenu";
import { IconClose } from "@/components/icons";
import { authStorage, type StoredAuth } from "@/lib/authStorage";
import { WEB_APP_URL } from "@/lib/config";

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

  // Everything below (roster, draft plan, board, insights) is real product
  // value that used to render with no 4th & Long account at all — this is
  // the deliberate hard gate that makes an account the front door instead
  // of an afterthought link at the bottom of a working sidebar.
  const [auth, setAuth] = useState<StoredAuth | null | undefined>(undefined);
  useEffect(() => {
    authStorage.getValue().then(setAuth);
    const unwatch = authStorage.watch((value) => setAuth(value));
    return unwatch;
  }, []);

  const tabs: { key: Tab; label: string }[] = [
    { key: "roster", label: "Roster" },
    { key: "plan", label: hasDrafted ? "My Team" : "Draft Plan" },
    { key: "board", label: "Draft Board" },
    { key: "insights", label: "Insights" },
  ];

  return (
    <>
      {auth && leagueId && teamId && roster.players !== null && !roster.viewingOtherTeam && (
        <>
          {/* Self-gated on "not connected at all yet" vs. AutopilotPrompt's
              "connected but not Auto-Pilot" — see each component's own
              condition. Never both at once: connecting reloads the page,
              so by the time AutopilotPrompt's condition could become true,
              this one has already re-evaluated to false. */}
          <ConnectTeamPrompt
            leagueId={leagueId}
            teamId={teamId}
            teamName={roster.teamName}
            leagueName={roster.leagueName}
            season={SEASON}
          />
          <AutopilotPrompt
            leagueId={leagueId}
            teamId={teamId}
            teamName={roster.teamName}
            leagueName={roster.leagueName}
            season={SEASON}
          />
        </>
      )}

      <button
        onClick={() => setOpen((o) => !o)}
        aria-label="4th & Long"
        className={open ? "" : "animate-glow-pulse"}
        style={{
          position: "fixed",
          bottom: 16,
          right: 16,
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
          zIndex: 2147483647,
          fontFamily: "var(--font-body)",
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

      <div
        style={{
          position: "fixed",
          top: 0,
          right: 0,
          height: "100vh",
          width: 400,
          maxWidth: "92vw",
          background: "var(--board)",
          backgroundImage:
            "radial-gradient(ellipse 480px 280px at 100% 0%, var(--accent-o-dim), transparent 60%)",
          borderLeft: "1px solid var(--wire)",
          boxShadow: "-4px 0 16px rgba(0,0,0,0.35), -24px 0 56px -20px rgba(0,0,0,0.65)",
          zIndex: 2147483646,
          transform: open ? "translateX(0)" : "translateX(100%)",
          transition: "transform 260ms cubic-bezier(0.16,1,0.3,1)",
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
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <BrandMark size={18} />
            <div style={{ font: "800 15px var(--font-display)", letterSpacing: "0.04em", color: "var(--chalk)" }}>
              4TH &amp; LONG
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {auth && <ExtensionAccountMenu email={auth.email} />}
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
              <IconClose size={16} />
            </button>
          </div>
        </div>

        {auth === undefined && (
          <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <p style={{ color: "var(--chalk-dim)", fontSize: 12 }}>Loading…</p>
          </div>
        )}

        {auth === null && <SignInGate />}

        {auth && (
          <>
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
                    color: tab === t.key ? "var(--board-deep)" : "var(--chalk-dim)",
                    font: tab === t.key ? "800 10.5px var(--font-body)" : "700 10.5px var(--font-body)",
                    letterSpacing: "0.02em",
                    cursor: "pointer",
                    boxShadow: tab === t.key ? "0 2px 8px var(--accent-o-dim)" : "none",
                    transition: "background 160ms ease, color 160ms ease, box-shadow 160ms ease",
                  }}
                  onMouseEnter={(e) => {
                    if (tab !== t.key) e.currentTarget.style.color = "var(--chalk)";
                  }}
                  onMouseLeave={(e) => {
                    if (tab !== t.key) e.currentTarget.style.color = "var(--chalk-dim)";
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div key={tab} className="animate-fade-up" style={{ flex: 1, overflowY: "auto", padding: 14 }}>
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
          </>
        )}
      </div>
    </>
  );
}

// The front door for everything else in this panel — roster viewing, draft
// planning, the board, and insights all used to work with no 4th & Long
// account at all, which meant the extension delivered its real value for
// free with no sign-up funnel behind it. This is that funnel: nothing past
// this gate renders until authStorage actually holds a token.
function SignInGate() {
  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 14,
        padding: "0 28px",
        textAlign: "center",
      }}
    >
      <p style={{ margin: 0, color: "var(--chalk-dim)", fontSize: 13, lineHeight: 1.5 }}>
        Sign in to 4th &amp; Long to see your roster, close-call badges, AI reasoning, and Auto-Pilot right on
        this page.
      </p>
      <a
        href={`${WEB_APP_URL}/extension/connect`}
        target="_blank"
        rel="noreferrer"
        style={{
          padding: "10px 22px",
          borderRadius: 8,
          background: "var(--accent-o)",
          color: "var(--board-deep)",
          font: "800 13px var(--font-body)",
          textDecoration: "none",
        }}
      >
        Sign in / Sign up
      </a>
    </div>
  );
}

// Shared with FloatingPanel.tsx's identical mark — an amber ring + a
// rust-red X, read as "the 4th-down decision point." Not extracted into a
// shared component across the two files since each already carries its
// own local hover-handlers/sizing right around it; duplicating ~8 lines of
// SVG here is cheaper than threading a shared component through both.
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

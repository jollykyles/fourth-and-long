import { useEffect, useState } from "react";
import { callBackground } from "@/lib/messages";
import { dismissedConnectPrompts, connectPromptKey } from "@/lib/connectPromptStorage";
import type { MyLeague } from "@/lib/backendApi";
import { IconCheckCircle, IconSpinner } from "@/components/icons";

interface ConnectTeamPromptProps {
  leagueId: string;
  teamId: number;
  teamName: string | null;
  leagueName: string | null;
  season: string;
}

// The actual front door this product was built around: land on a real ESPN
// team page, signed in, team not on file yet — get asked, in one click, no
// new tab, no devtools, no typing a league id or pasting espn_s2/SWID.
// "Connect" sends backend:connectTeam to the background worker, which reads
// espn_s2/SWID via chrome.cookies (background.ts's
// connectTeamWithBrowserCookies) the exact same proven way the Auto-Pilot
// consent flow already does — just without that flow's separate disclosure
// page, since this isn't turning on anything that acts autonomously.
//
// Deliberately a full-viewport modal, not a corner card like
// AutopilotPrompt.tsx's — that one is a secondary upsell for an
// already-connected team; this is the primary, first thing a brand-new
// user should see, so it gets the more prominent treatment.
export function ConnectTeamPrompt({ leagueId, teamId, teamName, leagueName, season }: ConnectTeamPromptProps) {
  const [myLeagues, setMyLeagues] = useState<MyLeague[] | null>(null);
  const [dismissed, setDismissed] = useState<string[] | null>(null);
  const [status, setStatus] = useState<"idle" | "connecting" | "connected" | "error">("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    callBackground<{ leagues: MyLeague[] }>({ type: "backend:myLeagues" })
      .then((data) => setMyLeagues(data.leagues))
      .catch(() => setMyLeagues([]));
    dismissedConnectPrompts.getValue().then(setDismissed);
  }, []);

  if (myLeagues === null || dismissed === null) return null;

  const key = connectPromptKey(leagueId, teamId);
  if (dismissed.includes(key)) return null;

  // Any row at all for this exact league+team — unlike AutopilotPrompt's
  // narrower autopilot_enabled check, since this prompt's whole job is
  // done the moment a plain connection exists, whether or not Auto-Pilot
  // ever gets turned on afterward.
  const alreadyConnected = myLeagues.some((l) => l.platform === "espn" && l.espn_league_id === leagueId && l.espn_team_id === teamId);
  if (alreadyConnected) return null;

  function dismiss() {
    const next = [...(dismissed ?? []), key];
    setDismissed(next);
    dismissedConnectPrompts.setValue(next);
  }

  async function connect() {
    setStatus("connecting");
    setError(null);
    try {
      await callBackground({ type: "backend:connectTeam", leagueId, teamId, season, leagueName: leagueName ?? "" });
      setStatus("connected");
      // A real reload, not a local state update — SyncedRosterPlan.tsx's
      // suggestions/activity/free-agent sections resolve their own
      // internal leagues.id from scratch on mount, and this is the
      // simplest way to guarantee every one of them picks up the
      // brand-new row rather than threading a refetch signal through the
      // whole tree. Same call this codebase already makes after a real
      // lineup write, for the same underlying reason (see Sidebar.tsx).
      setTimeout(() => location.reload(), 900);
    } catch (err) {
      setStatus("error");
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2147483647,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(10, 23, 18, 0.72)",
        fontFamily: "var(--font-body)",
      }}
    >
      <div
        className="animate-pop-in"
        style={{
          width: 340,
          padding: 24,
          borderRadius: "var(--radius-lg, 18px)",
          background: "var(--board)",
          border: "1px solid var(--wire)",
          boxShadow: "0 4px 16px rgba(0,0,0,0.45), 0 30px 70px -20px rgba(0,0,0,0.75)",
          textAlign: "center",
        }}
      >
        {status === "connected" ? (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, padding: "10px 0" }}>
            <IconCheckCircle size={36} className="text-accent-good" style={{ color: "var(--accent-good)" }} />
            <div style={{ font: "800 14px var(--font-display)", color: "var(--chalk)" }}>Connected!</div>
            <p style={{ margin: 0, fontSize: 12, color: "var(--chalk-dim)" }}>Refreshing…</p>
          </div>
        ) : (
          <>
            <div style={{ font: "800 10px var(--font-body)", letterSpacing: "0.08em", color: "var(--accent-o)", marginBottom: 8 }}>
              WE FOUND YOUR TEAM
            </div>
            <div style={{ font: "800 17px var(--font-display)", color: "var(--chalk)", lineHeight: 1.3 }}>
              {teamName ?? "This team"}
            </div>
            <p style={{ margin: "4px 0 16px", fontSize: 12, color: "var(--chalk-dim)" }}>
              {leagueName ?? "This league"} · ESPN
            </p>
            <p style={{ margin: "0 0 18px", fontSize: 12.5, color: "var(--chalk-dim)", lineHeight: 1.5 }}>
              Connect it to 4th &amp; Long? Free — real reasoning, close-call badges, and waiver intelligence, right on
              this page. Auto-Pilot (automatic lineup/waiver management) is a separate, optional upgrade later.
            </p>
            {status === "error" && (
              <p style={{ margin: "0 0 12px", fontSize: 11.5, color: "var(--accent-x)" }}>{error}</p>
            )}
            <div style={{ display: "flex", gap: 8 }}>
              <button
                onClick={dismiss}
                disabled={status === "connecting"}
                style={{
                  flex: 1,
                  padding: "10px 0",
                  borderRadius: 8,
                  border: "1px solid var(--wire)",
                  background: "transparent",
                  color: "var(--chalk-dim)",
                  font: "700 12.5px var(--font-body)",
                  cursor: "pointer",
                }}
              >
                Not now
              </button>
              <button
                onClick={connect}
                disabled={status === "connecting"}
                style={{
                  flex: 1.4,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  padding: "10px 0",
                  borderRadius: 8,
                  border: "none",
                  background: "var(--accent-o)",
                  color: "var(--board-deep)",
                  font: "800 12.5px var(--font-body)",
                  cursor: "pointer",
                  opacity: status === "connecting" ? 0.7 : 1,
                }}
              >
                {status === "connecting" && <IconSpinner size={13} />}
                {status === "connecting" ? "Connecting…" : "Connect"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

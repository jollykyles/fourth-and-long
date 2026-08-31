import { useEffect, useState } from "react";
import { callBackground } from "@/lib/messages";
import { WEB_APP_URL } from "@/lib/config";
import { dismissedAutopilotPrompts, promptKey } from "@/lib/autopilotPromptStorage";
import type { MyLeague } from "@/lib/backendApi";

interface AutopilotPromptProps {
  leagueId: string;
  teamId: number;
  teamName: string | null;
  leagueName: string | null;
  season: string;
}

// A more prominent trigger for the exact same entry point as the banner
// inside My Team (SyncedRosterPlan.tsx's AutopilotBanner) — surfaces itself
// as soon as we can tell this specific team isn't Auto-Pilot-connected yet,
// instead of waiting for the user to notice the banner inside a tab. Opens
// the same consent page (app/(app)/extension/autopilot-connect); nothing
// about what gets disclosed, or when espn_s2/SWID actually get read, is any
// different because of where the "yes" click lives — see that page and
// background.ts's autopilot-enable handler for the parts that actually
// matter for that.
export function AutopilotPrompt({ leagueId, teamId, teamName, leagueName, season }: AutopilotPromptProps) {
  const [myLeagues, setMyLeagues] = useState<MyLeague[] | null>(null);
  const [dismissed, setDismissed] = useState<string[] | null>(null);

  useEffect(() => {
    // Best-effort on both — this is a proactive nice-to-have layered on top
    // of the always-available banner, not core functionality, so a failure
    // here just means the prompt doesn't show rather than an error state.
    callBackground<{ leagues: MyLeague[] }>({ type: "backend:myLeagues" })
      .then((data) => setMyLeagues(data.leagues))
      .catch(() => setMyLeagues([]));
    dismissedAutopilotPrompts.getValue().then(setDismissed);
  }, []);

  if (myLeagues === null || dismissed === null) return null;

  const key = promptKey(leagueId, teamId);
  if (dismissed.includes(key)) return null;

  // Only ever the "upsell an already-connected team to Auto-Pilot" prompt —
  // a team with no row at all yet is ConnectTeamPrompt.tsx's job (the free,
  // frictionless first connect), not this one's. Checking merely
  // `!autopilot_enabled` used to conflate those two cases, since both a
  // missing row and a plain-connected row read as "not enabled", causing
  // this and ConnectTeamPrompt to render simultaneously for a brand-new team.
  const connectedLeague = myLeagues.find(
    (l) => l.platform === "espn" && l.espn_league_id === leagueId && l.espn_team_id === teamId
  );
  if (!connectedLeague || connectedLeague.autopilot_enabled) return null;

  function dismiss() {
    const next = [...(dismissed ?? []), key];
    setDismissed(next);
    dismissedAutopilotPrompts.setValue(next);
  }

  const params = new URLSearchParams({ leagueId, teamId: String(teamId), season, leagueName: leagueName ?? "" });

  return (
    <div
      style={{
        position: "fixed",
        bottom: 68,
        right: 16,
        width: 260,
        padding: 14,
        borderRadius: "var(--radius)",
        background: "var(--board)",
        border: "1px solid var(--accent-o)",
        boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
        zIndex: 2147483647,
        fontFamily: "var(--font-body)",
      }}
    >
      <div style={{ font: "800 12px var(--font-display)", letterSpacing: "0.03em", color: "var(--chalk)" }}>
        Connect {teamName ?? "this team"}?
      </div>
      <p style={{ margin: "6px 0 12px", fontSize: 11.5, color: "var(--chalk-dim)", lineHeight: 1.4 }}>
        Free to connect — unlocks Auto-Pilot, letting 4th &amp; Long manage your lineup and waivers automatically
        ($5/mo, optional).
      </p>
      <div style={{ display: "flex", gap: 6 }}>
        <a
          href={`${WEB_APP_URL}/extension/autopilot-connect?${params.toString()}`}
          target="_blank"
          rel="noreferrer"
          onClick={dismiss}
          style={{
            flex: 1,
            textAlign: "center",
            padding: "7px 0",
            borderRadius: 6,
            background: "var(--accent-o)",
            color: "var(--board)",
            font: "700 11px var(--font-body)",
            textDecoration: "none",
          }}
        >
          Connect
        </a>
        <button
          onClick={dismiss}
          style={{
            flex: 1,
            padding: "7px 0",
            borderRadius: 6,
            border: "1px solid var(--wire)",
            background: "transparent",
            color: "var(--chalk-dim)",
            font: "700 11px var(--font-body)",
            cursor: "pointer",
          }}
        >
          Not now
        </button>
      </div>
    </div>
  );
}

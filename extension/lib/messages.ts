import { browser } from "#imports";
import type { RosterFlagPlayer, AuditLogEntry } from "@/lib/backendApi";

// Internal message protocol between extension pages/content scripts and
// the background service worker. Centralized here because literally every
// external call (Sleeper's API, our own backend) has to go through the
// background worker — content scripts are subject to normal CORS even
// with host_permissions declared, only the background worker (and, per
// Chrome's docs, extension pages like the popup) get the bypass. Routing
// everything through one place removes any need to reason about that
// per call site.
export type BackgroundRequest =
  | { type: "sleeper:getLeague"; leagueId: string }
  | { type: "sleeper:getLeagueUsers"; leagueId: string }
  | { type: "sleeper:getLeagueRosters"; leagueId: string }
  | { type: "backend:rosterFlags"; players: RosterFlagPlayer[] }
  | { type: "backend:recommendation"; sleeperPlayerId: string; season: string; seasonType: string; week: number }
  | { type: "backend:myLeagues" }
  | { type: "backend:autopilotStatus" }
  // Reads espn_s2/SWID via chrome.cookies (background-only, see
  // background.ts's connectEspnTeam) — the plain "connect this team, free"
  // flow, distinct from the externally_connectable
  // fourth-and-long:autopilot-enable message that
  // app/(app)/extension/autopilot-connect sends: this one fires entirely
  // from inside the extension (ConnectTeamPrompt.tsx), no new tab, no
  // Auto-Pilot consent screen, since it isn't turning anything on that
  // acts autonomously — just recording that these credentials exist.
  | { type: "backend:connectTeam"; leagueId: string; teamId: number; season: string; leagueName: string }
  | { type: "backend:leagueRoster"; leagueId: string }
  | { type: "backend:draftBoard"; season: string }
  | { type: "backend:suggestions"; leagueId: string }
  | { type: "backend:leagueActivity"; leagueId: string }
  | { type: "backend:autopilotActivity"; leagueId: string }
  | { type: "backend:protectedPlayers"; leagueId: string }
  | { type: "backend:setPlayerProtected"; leagueId: string; sleeperPlayerId: string; protect: boolean }
  | { type: "backend:pendingDecisions"; leagueId: string }
  | { type: "backend:cancelPendingDecision"; leagueId: string; decisionId: string }
  | { type: "backend:playerNews"; espnPlayerId: number }
  | { type: "backend:teamSignalEvents"; sleeperPlayerIds: string[]; season: string }
  | { type: "backend:logAuditEvent"; entry: AuditLogEntry }
  | { type: "backend:draftInsights"; season: string }
  | { type: "backend:draftPlan"; leagueId: string; teamId: number; season: string }
  | {
      type: "backend:assignDraftPlanSlot";
      leagueId: string;
      teamId: number;
      season: string;
      slotLabel: string;
      sleeperPlayerId: string | null;
    }
  | { type: "openDraftBoard" };

export async function callBackground<T>(request: BackgroundRequest): Promise<T> {
  const response = await browser.runtime.sendMessage(request);
  if (response?.error) throw new Error(response.error);
  return response.data as T;
}

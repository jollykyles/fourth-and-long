import { authStorage } from "@/lib/authStorage";
import { WEB_APP_URL } from "@/lib/config";
import { getLeague, getLeagueUsers, getLeagueRosters } from "@/lib/sleeperApi";
import {
  fetchRosterFlags,
  fetchRecommendation,
  fetchMyLeagues,
  fetchLeagueRoster,
  fetchDraftBoard,
  fetchSuggestions,
  fetchLeagueActivity,
  fetchAutopilotActivity,
  fetchProtectedPlayers,
  setPlayerProtected,
  fetchPendingDecisions,
  cancelPendingDecision,
  fetchPlayerNews,
  fetchTeamSignalEvents,
  fetchDraftInsights,
  fetchDraftPlan,
  assignDraftPlanSlot,
  connectEspnTeam,
  fetchAutopilotStatus,
  logAuditEvent,
} from "@/lib/backendApi";
import type { BackgroundRequest } from "@/lib/messages";

interface AuthBridgeMessage {
  type: "fourth-and-long:auth";
  token: string;
  email: string;
}

function isAuthBridgeMessage(msg: unknown): msg is AuthBridgeMessage {
  return (
    typeof msg === "object" &&
    msg !== null &&
    (msg as { type?: unknown }).type === "fourth-and-long:auth" &&
    typeof (msg as { token?: unknown }).token === "string" &&
    typeof (msg as { email?: unknown }).email === "string"
  );
}

// Sent by app/(app)/extension/autopilot-connect only after it has shown the
// specific Auto-Pilot disclosure and the user clicked through it — this
// message itself is the trigger to go read espn_s2/SWID via chrome.cookies.
interface AutopilotEnableMessage {
  type: "fourth-and-long:autopilot-enable";
  leagueId: string;
  teamId: number;
  season: string;
  leagueName: string;
}

function isAutopilotEnableMessage(msg: unknown): msg is AutopilotEnableMessage {
  return (
    typeof msg === "object" &&
    msg !== null &&
    (msg as { type?: unknown }).type === "fourth-and-long:autopilot-enable" &&
    typeof (msg as { leagueId?: unknown }).leagueId === "string" &&
    typeof (msg as { teamId?: unknown }).teamId === "number" &&
    typeof (msg as { season?: unknown }).season === "string" &&
    typeof (msg as { leagueName?: unknown }).leagueName === "string"
  );
}

interface ConnectTeamParams {
  leagueId: string;
  teamId: number;
  season: string;
  leagueName: string;
}

// The only place in this codebase that ever reads espn_s2/SWID — every
// other ESPN interaction (reads via espn-interceptor.content.ts, writes via
// its MAIN-world fetch) deliberately never touches these cookies at all,
// piggybacking on requests the page's own script already made. chrome.cookies
// is a background-only, privileged API (not reachable from a content script
// or MAIN-world page code) requiring the "cookies" permission — see
// wxt.config.ts for why that specific permission is safe here: it only ever
// fires from the two thin wrappers below, each reachable only after its own
// specific consent moment (the Auto-Pilot disclosure page, or
// ConnectTeamPrompt.tsx's own on-page "connect this team?" prompt).
//
// Throws rather than returning a {success,error} shape — callers adapt that
// to whatever their own message channel expects (see the two wrappers).
async function connectTeamWithBrowserCookies(params: ConnectTeamParams, autopilotEnabled: boolean): Promise<{ id: string }> {
  const ESPN_URL = "https://fantasy.espn.com/";
  const [espnS2Cookie, swidCookie] = await Promise.all([
    browser.cookies.get({ url: ESPN_URL, name: "espn_s2" }),
    browser.cookies.get({ url: ESPN_URL, name: "SWID" }),
  ]);

  if (!espnS2Cookie?.value || !swidCookie?.value) {
    throw new Error("Couldn't find your ESPN login in this browser. Make sure you're signed into fantasy.espn.com, then try again.");
  }

  return connectEspnTeam({
    leagueId: params.leagueId,
    teamId: params.teamId,
    season: params.season,
    leagueName: params.leagueName,
    espnS2: espnS2Cookie.value,
    swid: swidCookie.value,
    autopilotEnabled,
  });
}

// externally_connectable wrapper (fourth-and-long:autopilot-enable, from
// app/(app)/extension/autopilot-connect) — {success,error} shape, matching
// every other handler on that same onMessageExternal listener.
async function handleAutopilotEnable(message: AutopilotEnableMessage): Promise<{ success: boolean; error?: string }> {
  try {
    await connectTeamWithBrowserCookies(message, true);
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Something went wrong." };
  }
}

export default defineBackground(() => {
  // The web-app-to-extension auth handoff: /extension/connect (only
  // reachable signed in) mints a token via /api/extension/auth and sends it
  // here. externally_connectable in wxt.config.ts restricts which origins
  // are even allowed to reach this listener at all, but sender.url is
  // checked again here too, since onMessageExternal fires for any allowed
  // origin, not just our own specific page.
  browser.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
    if (!sender.url || !sender.url.startsWith(WEB_APP_URL)) {
      sendResponse({ success: false, error: "Untrusted sender." });
      return;
    }

    // Side-effect-free health check — lets the web app's
    // useExtensionInstalled() hook detect whether this extension is
    // installed at all (a real chrome.runtime.sendMessage to an id nobody
    // has installed fails/times out with no response, which is the actual
    // signal that hook reads; this branch is just what a real install
    // responds with).
    if ((message as { type?: unknown })?.type === "fourth-and-long:ping") {
      sendResponse({ success: true });
      return;
    }

    if (isAuthBridgeMessage(message)) {
      authStorage.setValue({ token: message.token, email: message.email }).then(() => {
        sendResponse({ success: true });
      });
      return true; // keep the message channel open for the async sendResponse above
    }

    if (isAutopilotEnableMessage(message)) {
      handleAutopilotEnable(message).then(sendResponse);
      return true;
    }

    sendResponse({ success: false, error: "Unrecognized message." });
    return;
  });

  // Internal router (extension pages + content scripts -> here) — see
  // lib/messages.ts for why every external call is centralized in the
  // background worker instead of called directly from content scripts.
  browser.runtime.onMessage.addListener((message: BackgroundRequest, _sender, sendResponse) => {
    handleBackgroundRequest(message)
      .then((data) => sendResponse({ data }))
      .catch((err: unknown) =>
        sendResponse({ error: err instanceof Error ? err.message : "Something went wrong." })
      );
    return true;
  });

  // ESPN's fantasy app is a single-page app — clicking around inside it
  // (draft room -> roster, switching leagues) changes the URL via
  // history.pushState/replaceState, not a real page load, so content
  // scripts never get re-injected for it and an already-mounted panel is
  // stuck showing whatever was true when it first loaded. This is the
  // extension API built specifically to observe History-API navigation;
  // relaying it to the tab's own content scripts lets them re-derive
  // state (see lib/useEspnUrlParam.ts) without needing a hard reload.
  browser.webNavigation.onHistoryStateUpdated.addListener(
    (details) => {
      if (details.frameId !== 0) return; // top-level frame only
      browser.tabs.sendMessage(details.tabId, { type: "fourth-and-long:spa-navigation", url: details.url }).catch(() => {
        // No content script listening on this tab (e.g. it hasn't finished
        // injecting yet) — nothing to relay to.
      });
    },
    { url: [{ hostSuffix: "fantasy.espn.com" }] }
  );
});

async function handleBackgroundRequest(message: BackgroundRequest): Promise<unknown> {
  switch (message.type) {
    case "sleeper:getLeague":
      return getLeague(message.leagueId);
    case "sleeper:getLeagueUsers":
      return getLeagueUsers(message.leagueId);
    case "sleeper:getLeagueRosters":
      return getLeagueRosters(message.leagueId);
    case "backend:rosterFlags":
      return fetchRosterFlags(message.players);
    case "backend:recommendation":
      return fetchRecommendation(message.sleeperPlayerId, message.season, message.seasonType, message.week);
    case "backend:myLeagues":
      return fetchMyLeagues();
    case "backend:autopilotStatus":
      return fetchAutopilotStatus();
    case "backend:connectTeam":
      // Internal channel's convention (handleBackgroundRequest below)
      // already throws-on-error -> {error} for callBackground to surface,
      // so this can just throw directly rather than adapting to a
      // {success,error} shape the way handleAutopilotEnable's external
      // channel needs to.
      return connectTeamWithBrowserCookies(
        { leagueId: message.leagueId, teamId: message.teamId, season: message.season, leagueName: message.leagueName },
        false
      );
    case "backend:leagueRoster":
      return fetchLeagueRoster(message.leagueId);
    case "backend:draftBoard":
      return fetchDraftBoard(message.season);
    case "backend:suggestions":
      return fetchSuggestions(message.leagueId);
    case "backend:leagueActivity":
      return fetchLeagueActivity(message.leagueId);
    case "backend:autopilotActivity":
      return fetchAutopilotActivity(message.leagueId);
    case "backend:protectedPlayers":
      return fetchProtectedPlayers(message.leagueId);
    case "backend:setPlayerProtected":
      return setPlayerProtected(message.leagueId, message.sleeperPlayerId, message.protect);
    case "backend:pendingDecisions":
      return fetchPendingDecisions(message.leagueId);
    case "backend:cancelPendingDecision":
      return cancelPendingDecision(message.leagueId, message.decisionId);
    case "backend:playerNews":
      return fetchPlayerNews(message.espnPlayerId);
    case "backend:teamSignalEvents":
      return fetchTeamSignalEvents(message.sleeperPlayerIds, message.season);
    case "backend:logAuditEvent":
      return logAuditEvent(message.entry);
    case "backend:draftInsights":
      return fetchDraftInsights(message.season);
    case "backend:draftPlan":
      return fetchDraftPlan(message.leagueId, message.teamId, message.season);
    case "backend:assignDraftPlanSlot":
      return assignDraftPlanSlot({
        leagueId: message.leagueId,
        teamId: message.teamId,
        season: message.season,
        slotLabel: message.slotLabel,
        sleeperPlayerId: message.sleeperPlayerId,
      });
    case "openDraftBoard":
      // Content scripts can't call browser.tabs directly — only the
      // background worker and privileged extension pages (popup) can.
      await browser.tabs.create({ url: browser.runtime.getURL("/draftboard.html") });
      return undefined;
  }
}

import { WEB_APP_URL } from "@/lib/config";
import { authStorage } from "@/lib/authStorage";

export interface RosterFlagPlayer {
  sleeperPlayerId?: string;
  name?: string;
  team?: string | null;
  position?: string;
}

export interface RosterFlagResult {
  sleeperPlayerId: string | null;
  name: string | null;
  position: string | null;
  team: string | null;
  isCloseCall: boolean;
}

export interface Recommendation {
  verdict: "start" | "sit" | "flex-toss-up" | "cannot-play";
  reasoning_markdown: string;
}

export interface DraftBoardEntry {
  sleeperPlayerId: string;
  name: string;
  team: string | null;
  position: string;
  rank: number;
  score: number;
  verdict: "target" | "sleeper" | "watch" | null;
  reasoningMarkdown: string | null;
}

export interface MyLeague {
  id: string;
  platform: "sleeper" | "espn";
  league_name: string;
  team_name: string | null;
  season: string;
  espn_league_id: string | null;
  espn_team_id: number | null;
  autopilot_enabled: boolean;
}

export interface LeagueRosterPlayer {
  playerId: string;
  sleeperPlayerId: string | null;
  name: string;
  position: string | null;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
  isCloseCall: boolean;
}

export interface DraftPlanSlot {
  slotLabel: string;
  slotOrder: number;
  eligiblePositions: string[];
  player: {
    sleeperPlayerId: string;
    name: string;
    team: string | null;
    position: string | null;
    currentRank: number | null;
    verdict: "target" | "sleeper" | "watch" | null;
  } | null;
  baselineRank: number | null;
  trending: "up" | "down" | null;
  suggestion:
    | {
        sleeperPlayerId: string;
        name: string;
        team: string | null;
        position: string;
        rank: number;
        verdict: "target" | "sleeper" | "watch";
      }
    | null;
}

// Only ever called from the background service worker — extension pages
// and content scripts both relay through it (see background.ts's onMessage
// handler) so there's exactly one place that needs host_permissions-based
// CORS bypass reasoned about, instead of re-deriving it per call site.
async function authedFetch(path: string, init?: RequestInit) {
  const auth = await authStorage.getValue();
  if (!auth) throw new Error("Not connected — open the popup and connect your account.");

  const res = await fetch(`${WEB_APP_URL}${path}`, {
    ...init,
    headers: {
      ...init?.headers,
      Authorization: `Bearer ${auth.token}`,
      "Content-Type": "application/json",
    },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? `Request failed: ${res.status}`);
  return data;
}

export async function fetchRosterFlags(players: RosterFlagPlayer[]): Promise<{
  results: RosterFlagResult[];
  signalsSeason: string | null;
  signalsWeek: number | null;
  signalsSeasonType: string | null;
}> {
  return authedFetch("/api/extension/roster-flags", {
    method: "POST",
    body: JSON.stringify({ players }),
  });
}

export async function fetchMyLeagues(): Promise<{ leagues: MyLeague[] }> {
  return authedFetch("/api/leagues");
}

// Checked before a suggestion's Swap/Add button is allowed to actually
// execute (see SyncedRosterPlan.tsx) — that execution goes straight from
// the browser to ESPN's API and never touches our backend, so this is the
// only real checkpoint able to gate it on Auto-Pilot being paid for.
export async function fetchAutopilotStatus(): Promise<{ entitled: boolean }> {
  return authedFetch("/api/subscriptions/autopilot-status");
}

// Backs the popup's quick team-status view (components/TeamQuickView.tsx) —
// works from any tab, not just an open ESPN page, since it's a normal
// backend read (same endpoint the web dashboard uses) rather than anything
// depending on espn-interceptor.content.ts catching a live page fetch.
export async function fetchLeagueRoster(leagueId: string): Promise<{
  platform: "sleeper" | "espn";
  leagueName: string;
  players: LeagueRosterPlayer[];
  signalsSeason: string | null;
  signalsWeek: number | null;
  signalsSeasonType: string | null;
  // Epoch ms — null once the draft has actually happened or none is
  // scheduled yet. ESPN-only, always null for a Sleeper league.
  draftDate: number | null;
}> {
  return authedFetch(`/api/leagues/${leagueId}/roster`);
}

// Called only from background.ts's autopilot-enable handler, after the
// consent page (app/(app)/extension/autopilot-connect) has recorded
// acceptance — espnS2/swid arrive already read via chrome.cookies, not
// typed in anywhere. Signed-in only, not subscription-gated — connecting is
// free (see that route's comment for why); the paid part is automated
// execution using these credentials, gated separately once it exists.
// autopilotEnabled defaults to true server-side when omitted (see that
// route) — kept optional here rather than required at every call site,
// since the vast majority of real calls (app/(app)/extension/
// autopilot-connect's consent flow) do want it on, and the plain "just
// connect this team" flow (ConnectTeamPrompt.tsx) is the one exception
// that explicitly passes false.
export async function connectEspnTeam(params: {
  leagueId: string;
  teamId: number;
  season: string;
  leagueName: string;
  espnS2: string;
  swid: string;
  autopilotEnabled?: boolean;
}): Promise<{ id: string }> {
  return authedFetch("/api/extension/espn-autopilot-connect", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export async function fetchDraftBoard(season: string): Promise<{ board: DraftBoardEntry[]; season: string }> {
  return authedFetch(`/api/extension/draft-board?season=${season}`);
}

// Mirrors lib/autopilot/waiverDecisions.ts's WaiverDecision on the web app
// exactly — same free decision engine (app/api/leagues/[id]/suggestions),
// same shape, just consumed from the extension instead of the dashboard.
export interface WaiverSuggestion {
  addEspnPlayerId: number;
  addName: string;
  addStatus: string;
  dropEspnPlayerId: number;
  dropName: string;
  position: string;
  reason: string;
}

// The "moveToIR" case of the web app's LineupDecision.
export interface IRSuggestion {
  kind: "moveToIR";
  benchEspnPlayerId: number;
  benchName: string;
  reason: string;
}

// The "swap" case of lib/autopilot/lineupDecisions.ts's LineupDecision —
// Auto-Pilot's real, injury/verdict/bye/projection-aware suggestion for a
// specific starter. Supersedes findSuggestion in SyncedRosterPlan.tsx
// (static draft-rank comparison only, blind to injury status) as the
// primary suggestion source; findSuggestion stays only as a fallback for
// when the engine has no opinion at all.
export interface SwapDecision {
  kind: "swap";
  starterEspnPlayerId: number;
  starterName: string;
  starterLineupSlotId: number;
  benchEspnPlayerId: number;
  benchName: string;
  benchLineupSlotId: number;
  reason: string;
}

// Mirrors lib/autopilot/computeTeamDecisions.ts's NamedEspnRecommendation
// exactly — ESPN's own lineup opinion, not this project's.
export interface EspnRecommendation {
  currentProjectedPoints: number;
  newProjectedPoints: number;
  currentWinPct: number;
  newWinPct: number;
  items: Array<{ espnPlayerId: number; name: string; fromLineupSlotId: number; toLineupSlotId: number }>;
}

// Mirrors lib/espn/matchupContext.ts's PlayerMatchup plus the onBye field
// lib/autopilot/computeTeamDecisions.ts folds in — see that file's own
// comment on why the two are computed together (roster/decision logic and
// this display data must never disagree on which players are on bye).
// Informational only, same as espnRecommendation above: never blended into
// the autopilot's own swap trigger, since ESPN's own weekly projection is
// already matchup-aware.
export interface PlayerMatchup {
  espnPlayerId: number;
  opponentAbbr: string | null;
  isHome: boolean;
  rating: { average: number; rank: number } | null;
  onBye: boolean;
}

// Free for every connected ESPN league, same as the web dashboard's
// identical call — no Auto-Pilot entitlement check on this read, only on
// the execute side (handleWaiverSuggestion/handleIRSuggestion/
// handleEspnRecommendation in SyncedRosterPlan.tsx).
export async function fetchSuggestions(leagueId: string): Promise<{
  waiverDecisions: WaiverSuggestion[];
  irDecisions: IRSuggestion[];
  swapDecisions: SwapDecision[];
  espnRecommendation: EspnRecommendation | null;
  matchups: PlayerMatchup[];
}> {
  const data = await authedFetch(`/api/leagues/${leagueId}/suggestions`);
  const decisions = data.lineupDecisions as Array<{ kind: string }>;
  return {
    waiverDecisions: data.waiverDecisions,
    irDecisions: decisions.filter((d): d is IRSuggestion => d.kind === "moveToIR"),
    swapDecisions: decisions.filter((d): d is SwapDecision => d.kind === "swap"),
    espnRecommendation: data.espnRecommendation,
    matchups: data.matchups ?? [],
  };
}

// Mirrors lib/espn/news.ts's PlayerNewsItem exactly — real ESPN
// news/wire content. No league scoping, no auth on the underlying ESPN
// call (see the route's own comment) — just batched player ids.
export interface PlayerNewsItem {
  espnPlayerId: number;
  type: string;
  headline: string;
  story: string | null;
  published: string;
}

export async function fetchPlayerNews(espnPlayerId: number): Promise<{ items: PlayerNewsItem[] }> {
  return authedFetch(`/api/players/news?playerId=${espnPlayerId}`);
}

// Mirrors lib/espn/activity.ts's LeagueActivityEntry (plus resolved
// names, added server-side in the route) exactly.
export interface LeagueActivityEntry {
  topicId: string;
  date: string;
  type: string;
  messageTypeId: number;
  label: string | null;
  espnPlayerId: number | null;
  toTeamId: number | null;
  fromTeamId: number | null;
  isSystemGenerated: boolean;
  playerName: string | null;
  toTeamName: string | null;
  fromTeamName: string | null;
}

// League-wide — every team's adds/drops/processed waiver claims, not just
// this user's own. Free, same as fetchSuggestions: reads ESPN's own
// already-public-to-the-league data, nothing this product decided.
export async function fetchLeagueActivity(leagueId: string): Promise<{ entries: LeagueActivityEntry[] }> {
  return authedFetch(`/api/leagues/${leagueId}/activity?days=14`);
}

// Mirrors app/(app)/dashboard/page.tsx's AutopilotActivitySection exactly
// — same underlying audit_log data, just consumed from the extension
// instead of the dashboard (which previously had no equivalent at all,
// see the "at a glance" backlog item this fills in).
export interface AutopilotActivityEntry {
  id: string;
  action: string;
  resultStatus: "success" | "error";
  reason: string | null;
  decisionCount: number | null;
  errorMessage: string | null;
  createdAt: string;
}

export async function fetchAutopilotActivity(leagueId: string): Promise<{ entries: AutopilotActivityEntry[] }> {
  return authedFetch(`/api/leagues/${leagueId}/autopilot-activity`);
}

// A standing, per-league "never touch this player" preference — mirrors
// the web dashboard's identical feature. Free for any connected league,
// not gated on entitlement (see the route's own comment).
export async function fetchProtectedPlayers(leagueId: string): Promise<{ sleeperPlayerIds: string[] }> {
  return authedFetch(`/api/leagues/${leagueId}/protected-players`);
}

export async function setPlayerProtected(leagueId: string, sleeperPlayerId: string, protect: boolean): Promise<{ ok: boolean }> {
  return authedFetch(`/api/leagues/${leagueId}/protected-players`, {
    method: protect ? "POST" : "DELETE",
    body: JSON.stringify({ sleeperPlayerId }),
  });
}

// The review half of the decide/hold/review/execute window — today's
// still-`pending` rows the decide cron already queued for this league, not
// yet acted on by the execute cron ~2h later. Mirrors the web dashboard's
// identical pending-decisions section.
export interface PendingDecision {
  id: string;
  kind: string;
  summary: string;
  reason: string;
  executeAfter: string;
  createdAt: string;
}

export async function fetchPendingDecisions(leagueId: string): Promise<{ decisions: PendingDecision[] }> {
  return authedFetch(`/api/leagues/${leagueId}/pending-decisions`);
}

export async function cancelPendingDecision(leagueId: string, decisionId: string): Promise<{ ok: boolean }> {
  return authedFetch(`/api/leagues/${leagueId}/pending-decisions/${decisionId}/cancel`, { method: "POST" });
}

export interface AuditLogEntry {
  actor: "user" | "autopilot";
  espnLeagueId: string;
  espnTeamId: number;
  action: string;
  requestPayload: unknown;
  resultStatus: "success" | "error";
  responsePayload?: unknown;
  errorMessage?: string;
}

// Fire-and-forget from the caller's side (see SyncedRosterPlan.tsx) — a
// logging failure must never block or error out the user's actual roster
// action, so this rejecting is expected to be swallowed by the caller, not
// propagated into the UI.
export async function logAuditEvent(entry: AuditLogEntry): Promise<void> {
  await authedFetch("/api/extension/audit-log", {
    method: "POST",
    body: JSON.stringify(entry),
  });
}

export interface TeamSignalEvent {
  sleeperPlayerId: string;
  name: string;
  metric: string;
  metricLabel: string;
  previousValue: string | null;
  newValue: string;
  recordedAt: string;
}

// Takes sleeperPlayerIds directly (already resolved on the caller's side
// via roster-flags) rather than a leagueId — same tradeoff roster-flags
// itself makes, avoiding a second server-side roster lookup for ids the
// extension already has.
export async function fetchTeamSignalEvents(sleeperPlayerIds: string[], season: string): Promise<{ events: TeamSignalEvent[] }> {
  return authedFetch("/api/extension/team-signal-events", {
    method: "POST",
    body: JSON.stringify({ sleeperPlayerIds, season }),
  });
}

export interface DraftInsightMover {
  sleeperPlayerId: string;
  name: string;
  team: string | null;
  position: string;
  currentRank: number;
  previousRank: number;
  delta: number;
}

export async function fetchDraftInsights(
  season: string
): Promise<{ movers: DraftInsightMover[]; runsRecorded: number; message?: string; latestRunAt?: string }> {
  return authedFetch(`/api/extension/draft-insights?season=${season}`);
}

export async function fetchDraftPlan(
  leagueId: string,
  teamId: number,
  season: string
): Promise<{ slots: DraftPlanSlot[]; season: string }> {
  return authedFetch(`/api/extension/draft-plan?leagueId=${leagueId}&teamId=${teamId}&season=${season}`);
}

export async function assignDraftPlanSlot(params: {
  leagueId: string;
  teamId: number;
  season: string;
  slotLabel: string;
  sleeperPlayerId: string | null;
}): Promise<{ ok: true }> {
  return authedFetch("/api/extension/draft-plan/assign", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export async function fetchRecommendation(
  sleeperPlayerId: string,
  season: string,
  seasonType: string,
  week: number
): Promise<{ recommendation: Recommendation | null; isCloseCall: boolean }> {
  return authedFetch(`/api/recommendations/${sleeperPlayerId}?season=${season}&seasonType=${seasonType}&week=${week}`);
}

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
  verdict: "start" | "sit" | "flex-toss-up";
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
  season: string;
  espn_league_id: string | null;
  espn_team_id: number | null;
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

export async function fetchDraftBoard(season: string): Promise<{ board: DraftBoardEntry[]; season: string }> {
  return authedFetch(`/api/extension/draft-board?season=${season}`);
}

export async function fetchRecommendation(
  sleeperPlayerId: string,
  season: string,
  seasonType: string,
  week: number
): Promise<{ recommendation: Recommendation | null; isCloseCall: boolean }> {
  return authedFetch(`/api/recommendations/${sleeperPlayerId}?season=${season}&seasonType=${seasonType}&week=${week}`);
}

import "server-only";
import { buildEspnCookieHeader, type EspnAuth } from "@/lib/espn/client";

// ESPN's OWN lineup-optimization engine — a genuinely different endpoint
// from the transactions one (teams/{id}/recommendations, not
// leagues/{id}/transactions), confirmed via a real captured live fetch of
// the "Recommends" page. Unlike this project's own lib/autopilot/
// lineupDecisions.ts (a from-scratch heuristic over draft-board rank and
// weekly projections), this is whatever ESPN's real production system
// actually computes — presumably informed by real matchup/defense/injury
// data this project doesn't have direct access to. Returned in the exact
// same shape postEspnLineupTransaction already consumes (a ready-to-send
// items[] array), not a separate format this project would need to
// translate.
const READS_BASE_URL = "https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl";

interface EspnRecommendationTransactionItem {
  playerId: number;
  type: string;
  fromLineupSlotId: number;
  toLineupSlotId: number;
}

interface EspnRecommendationResponse {
  recommendationType: string;
  currentProjectedPoints: number;
  newProjectedPoints: number;
  currentWinPct: number;
  newWinPct: number;
  transaction: {
    scoringPeriodId: number;
    teamId: number;
    items: EspnRecommendationTransactionItem[];
  };
}

export interface EspnLineupRecommendation {
  currentProjectedPoints: number;
  newProjectedPoints: number;
  currentWinPct: number;
  newWinPct: number;
  items: EspnRecommendationTransactionItem[];
}

// Confirmed present even when ESPN has nothing to suggest (an empty
// array), not just when there's a real recommendation — this project
// never guessed at that empty-state shape, it's read directly off a live
// response.
export async function getEspnLineupRecommendation(
  leagueId: string,
  seasonYear: number,
  teamId: number,
  auth: EspnAuth
): Promise<EspnLineupRecommendation | null> {
  const url = `${READS_BASE_URL}/seasons/${seasonYear}/segments/0/leagues/${leagueId}/teams/${teamId}/recommendations?recommendationTypeId=LINEUP&view=recommend`;
  const res = await fetch(url, {
    cache: "no-store",
    headers: { Cookie: buildEspnCookieHeader(auth) },
  });
  if (!res.ok) throw new Error(`ESPN lineup-recommendation fetch failed: ${res.status}`);
  const data = (await res.json()) as EspnRecommendationResponse[];
  const rec = data[0];
  if (!rec) return null;

  return {
    currentProjectedPoints: rec.currentProjectedPoints,
    newProjectedPoints: rec.newProjectedPoints,
    currentWinPct: rec.currentWinPct,
    newWinPct: rec.newWinPct,
    items: rec.transaction.items,
  };
}

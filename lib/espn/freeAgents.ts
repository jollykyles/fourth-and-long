import "server-only";
import { buildEspnCookieHeader, type EspnAuth } from "@/lib/espn/client";

// Server-side counterpart to extension/lib/espnFreeAgents.ts — same
// confirmed endpoint/header/filter shapes (that file's own doc comment:
// verified against a real captured request/response, the position-by-
// position free-agent browse that preceded a real waiver claim
// submission, not reverse-engineered from bundle code).

const POSITION_MAP: Record<number, string> = { 1: "QB", 2: "RB", 3: "WR", 4: "TE", 5: "K", 16: "D/ST" };

const PRO_TEAM_ID_TO_ABBR: Record<number, string> = {
  0: "FA", 1: "ATL", 2: "BUF", 3: "CHI", 4: "CIN", 5: "CLE", 6: "DAL", 7: "DEN", 8: "DET", 9: "GB",
  10: "TEN", 11: "IND", 12: "KC", 13: "LV", 14: "LAR", 15: "MIA", 16: "MIN", 17: "NE", 18: "NO",
  19: "NYG", 20: "NYJ", 21: "PHI", 22: "ARI", 23: "PIT", 24: "LAC", 25: "SF", 26: "SEA", 27: "TB",
  28: "WSH", 29: "CAR", 30: "JAX", 33: "BAL", 34: "HOU",
};
const ESPN_TO_SLEEPER_ABBR: Record<string, string> = { WSH: "WAS" };

function proTeamIdToAbbr(id: number): string | null {
  const abbr = PRO_TEAM_ID_TO_ABBR[id];
  if (!abbr || abbr === "FA") return null;
  return ESPN_TO_SLEEPER_ABBR[abbr] ?? abbr;
}

// Verbatim from the real captured X-Fantasy-Filter header except
// filterSlotIds (the position) and filterRanksForScoringPeriodIds (current
// week) — the only two fields that actually vary per request. See
// extension/lib/espnFreeAgents.ts's identical function for why the
// filterStatsForTopScoringPeriodIds.additionalValue encoding is kept
// exactly as captured rather than guessed at for other weeks.
function buildFreeAgentFilter(positionSlotId: number, scoringPeriodId: number): string {
  return JSON.stringify({
    players: {
      filterStatus: { value: ["FREEAGENT", "WAIVERS"] },
      filterSlotIds: { value: [positionSlotId] },
      filterRanksForScoringPeriodIds: { value: [scoringPeriodId] },
      limit: 50,
      offset: 0,
      sortPercOwned: { sortAsc: false, sortPriority: 1 },
      sortDraftRanks: { sortPriority: 100, sortAsc: true, value: "STANDARD" },
      filterRanksForRankTypes: { value: ["PPR"] },
      filterRanksForSlotIds: { value: [0, 2, 4, 6, 17, 16, 8, 9, 10, 12, 13, 24, 11, 14, 15] },
      filterStatsForTopScoringPeriodIds: { value: 2, additionalValue: ["002026", "102026", "002025", "1120261", "022026"] },
    },
  });
}

function getPlatformVersion(): string {
  const v = process.env.ESPN_PLATFORM_VERSION;
  if (!v) throw new Error("ESPN_PLATFORM_VERSION is not configured.");
  return v;
}

export interface EspnFreeAgent {
  espnPlayerId: number;
  name: string;
  position: string;
  team: string | null;
  injuryStatus: string | null;
  percentOwned: number;
  // Confirmed via a real captured kona_player_info response (top-level
  // `status` on each entry, not nested under `.player`) — a genuinely
  // uncontested player, and a player actually restricted by the league's
  // waiver rules, are two different ESPN player statuses that need two
  // different transaction `type`s to add (see lib/espn/write.ts's
  // postEspnFreeAgentTransaction vs postEspnWaiverTransaction). Every
  // value seen in the wild so far is "FREEAGENT" or "WAIVERS"; kept as a
  // plain string rather than a narrowed union since a third status
  // appearing and silently falling through `=== "FREEAGENT"` checks is a
  // safer failure mode than a type error hiding a real one ESPN sends.
  status: string;
}

// kona_player_info's response shape — a completely different top-level
// shape from the roster views (no teams[], a flat players[] instead),
// since this is ESPN's player-search view, not a roster view. Mirrors
// espnParse.ts's EspnFreeAgentResponse exactly.
interface EspnFreeAgentResponse {
  players: Array<{
    onTeamId: number;
    status: string;
    player: {
      id: number;
      fullName: string;
      defaultPositionId: number;
      proTeamId: number;
      injuryStatus?: string;
      ownership?: { percentOwned?: number };
    };
  }>;
}

export async function getEspnFreeAgents(
  leagueId: string,
  seasonYear: number,
  scoringPeriodId: number,
  positionSlotId: number,
  auth: EspnAuth
): Promise<EspnFreeAgent[]> {
  const platformVersion = getPlatformVersion();
  const url = `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${seasonYear}/segments/0/leagues/${leagueId}?scoringPeriodId=${scoringPeriodId}&view=kona_player_info&platformVersion=${platformVersion}`;

  const res = await fetch(url, {
    // See lib/espn/client.ts's identical comment — this is live pool data
    // (a claimed player should stop showing as available promptly), never
    // safe to cache at any layer.
    cache: "no-store",
    headers: {
      Cookie: buildEspnCookieHeader(auth),
      "X-Fantasy-Filter": buildFreeAgentFilter(positionSlotId, scoringPeriodId),
      "x-fantasy-platform": "espn-fantasy-web",
      "x-fantasy-source": "kona",
    },
  });
  if (!res.ok) throw new Error(`ESPN free-agent fetch failed: ${res.status}`);
  const data = (await res.json()) as EspnFreeAgentResponse;

  // onTeamId === 0 is filtered again here even though the request's
  // X-Fantasy-Filter (filterStatus: FREEAGENT/WAIVERS) already scopes to
  // available players server-side — a local guard against trusting that
  // filter alone, matching espnParse.ts's identical choice.
  return (data.players ?? [])
    .filter((p) => p.onTeamId === 0)
    .map((p) => {
      const player = p.player;
      const injuryStatus = player.injuryStatus;
      return {
        espnPlayerId: player.id,
        name: player.fullName,
        position: POSITION_MAP[player.defaultPositionId] ?? `POS_${player.defaultPositionId}`,
        team: proTeamIdToAbbr(player.proTeamId),
        injuryStatus: injuryStatus && injuryStatus !== "ACTIVE" ? injuryStatus : null,
        percentOwned: player.ownership?.percentOwned ?? 0,
        status: p.status,
      };
    });
}

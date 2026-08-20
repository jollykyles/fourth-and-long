// Endpoint, header name, and filter JSON shape below are confirmed against
// a real captured request/response — the free-agent/waiver pool browse
// (position-by-position) that preceded a real waiver claim submission, not
// reverse-engineered from bundle code. Sibling to espnWrite.ts's contract:
// same MAIN-world-does-the-fetch, isolated-world-sends-the-command pattern,
// since this also needs the user's real session cookies attached the same
// way every read/write here does.

// Verbatim from the real captured X-Fantasy-Filter header except
// filterSlotIds (the position) and filterRanksForScoringPeriodIds (current
// week), which are the only two fields that actually vary per request.
// filterStatsForTopScoringPeriodIds.additionalValue is some kind of
// season/week-coded identifier ESPN's own frontend computes — its encoding
// isn't understood, so it's kept exactly as captured rather than guessed
// at for other weeks. Nothing this extension actually reads (player id/
// name/position/team/injury/ownership%) depends on that field, so an
// imperfect value here is a safe degradation, not a correctness risk.
export function buildFreeAgentFilter(positionSlotId: number, scoringPeriodId: number): string {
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

export function buildFreeAgentUrl(leagueId: string, season: string, scoringPeriodId: number, platformVersion: string): string {
  return `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${season}/segments/0/leagues/${leagueId}?scoringPeriodId=${scoringPeriodId}&view=kona_player_info&platformVersion=${platformVersion}`;
}

interface EspnFreeAgentRequestMessage {
  source: "fourth-and-long";
  type: "espn-freeagent-request";
  requestId: string;
  leagueId: string;
  season: string;
  scoringPeriodId: number;
  positionSlotId: number;
}

interface EspnFreeAgentResponseMessage {
  source: "fourth-and-long";
  type: "espn-freeagent-response";
  requestId: string;
  ok: boolean;
  data: unknown;
}

export function isEspnFreeAgentRequestMessage(data: unknown): data is EspnFreeAgentRequestMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { source?: unknown }).source === "fourth-and-long" &&
    (data as { type?: unknown }).type === "espn-freeagent-request"
  );
}

function isEspnFreeAgentResponseMessage(data: unknown): data is EspnFreeAgentResponseMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { source?: unknown }).source === "fourth-and-long" &&
    (data as { type?: unknown }).type === "espn-freeagent-response"
  );
}

// Runs in isolated-world React code (SyncedRosterPlan.tsx's free-agent
// browser). Returns the raw response data — parsing (parseEspnFreeAgents,
// espnParse.ts) happens on this side, not MAIN's, same division of labor
// as every other read here.
export function requestFreeAgents(
  leagueId: string,
  season: string,
  scoringPeriodId: number,
  positionSlotId: number
): Promise<unknown> {
  const requestId = crypto.randomUUID();

  return new Promise((resolve, reject) => {
    function onMessage(event: MessageEvent) {
      if (event.source !== window) return;
      if (!isEspnFreeAgentResponseMessage(event.data)) return;
      if (event.data.requestId !== requestId) return;
      window.removeEventListener("message", onMessage);
      if (event.data.ok) resolve(event.data.data);
      else reject(new Error("Couldn't load free agents from ESPN."));
    }
    window.addEventListener("message", onMessage);

    const message: EspnFreeAgentRequestMessage = {
      source: "fourth-and-long",
      type: "espn-freeagent-request",
      requestId,
      leagueId,
      season,
      scoringPeriodId,
      positionSlotId,
    };
    window.postMessage(message, "*");
  });
}

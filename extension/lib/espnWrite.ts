// Shared between the MAIN-world sender (espn-interceptor.content.ts, which
// actually performs the fetch so the user's real ESPN session cookies
// attach automatically — same as every request ESPN's own frontend makes)
// and the isolated-world React UI that triggers it.
//
// Endpoint, headers, and both body shapes below are confirmed against two
// real captured requests (a lineup swap and a waiver add/drop), exported as
// HAR from an actual authenticated session — not reverse-engineered from
// minified JS alone. Error-response shape is NOT confirmed the same way
// (both captures succeeded); extractEspnErrorMessage's shapes come from
// ESPN's own bundle's error-handling code, treat as best-effort until a
// real failure response has been seen.

export interface EspnTransactionItem {
  playerId: number;
  type: "LINEUP" | "ADD" | "DROP";
  fromLineupSlotId?: number;
  toLineupSlotId?: number;
  toTeamId?: number;
  fromTeamId?: number;
}

export interface EspnTransactionBody {
  isLeagueManager: boolean;
  teamId: number;
  // FREEAGENT confirmed via a real captured successful add/drop of a truly
  // uncontested player (espnWrite.ts's WAIVER shape rejects those outright
  // — ESPN's own error: "<player> is not on waivers"). Same envelope as
  // WAIVER otherwise, but no bidAmount key at all, not even null — see
  // SyncedRosterPlan.tsx's handleAddDrop for where the type is chosen.
  type: "ROSTER" | "WAIVER" | "FREEAGENT";
  memberId: string;
  scoringPeriodId: number;
  executionType: "EXECUTE";
  items: EspnTransactionItem[];
  bidAmount?: number | null;
}

export interface EspnTransactionResultItem {
  playerId: number;
  type: string;
  fromLineupSlotId: number;
  toLineupSlotId: number;
  fromTeamId: number;
  toTeamId: number;
}

export interface EspnTransactionResult {
  id: string;
  status: string;
  isPending: boolean;
  items: EspnTransactionResultItem[];
}

export function buildEspnTransactionUrl(leagueId: string, season: string, platformVersion: string): string {
  return `https://lm-api-writes.fantasy.espn.com/apis/v3/games/ffl/seasons/${season}/segments/0/leagues/${leagueId}/transactions/?platformVersion=${platformVersion}`;
}

export const ESPN_WRITE_HEADERS = {
  accept: "application/json",
  "content-type": "application/json",
  "x-fantasy-platform": "espn-fantasy-web",
  "x-fantasy-source": "kona",
};

interface EspnWriteRequestMessage {
  source: "fourth-and-long";
  type: "espn-write-request";
  requestId: string;
  leagueId: string;
  season: string;
  body: EspnTransactionBody;
}

interface EspnWriteResponseMessage {
  source: "fourth-and-long";
  type: "espn-write-response";
  requestId: string;
  ok: boolean;
  status: number;
  data: unknown;
}

export function isEspnWriteRequestMessage(data: unknown): data is EspnWriteRequestMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { source?: unknown }).source === "fourth-and-long" &&
    (data as { type?: unknown }).type === "espn-write-request"
  );
}

function isEspnWriteResponseMessage(data: unknown): data is EspnWriteResponseMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { source?: unknown }).source === "fourth-and-long" &&
    (data as { type?: unknown }).type === "espn-write-response"
  );
}

// Runs in isolated-world React code. Posts the write command across the
// world boundary and resolves once the matching response comes back from
// espn-interceptor.content.ts (world:"MAIN").
export function sendEspnTransaction(leagueId: string, season: string, body: EspnTransactionBody): Promise<EspnTransactionResult> {
  const requestId = crypto.randomUUID();

  return new Promise((resolve, reject) => {
    function onMessage(event: MessageEvent) {
      if (event.source !== window) return;
      if (!isEspnWriteResponseMessage(event.data)) return;
      if (event.data.requestId !== requestId) return;
      window.removeEventListener("message", onMessage);
      if (event.data.ok) {
        resolve(event.data.data as EspnTransactionResult);
      } else {
        const message = extractEspnErrorMessage(event.data.data) ?? `ESPN rejected this move (status ${event.data.status}).`;
        reject(new Error(message));
      }
    }
    window.addEventListener("message", onMessage);

    const message: EspnWriteRequestMessage = {
      source: "fourth-and-long",
      type: "espn-write-request",
      requestId,
      leagueId,
      season,
      body,
    };
    window.postMessage(message, "*");
  });
}

function extractEspnErrorMessage(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  const obj = data as Record<string, unknown>;
  if (typeof obj.message === "string") return obj.message;
  if (Array.isArray(obj.messages) && typeof obj.messages[0] === "string") return obj.messages[0];
  if (Array.isArray(obj.errors) && obj.errors.length > 0) {
    const first = obj.errors[0];
    if (typeof first === "object" && first !== null && typeof (first as { message?: unknown }).message === "string") {
      return (first as { message: string }).message;
    }
  }
  return null;
}

import "server-only";
import { buildEspnCookieHeader, type EspnAuth } from "@/lib/espn/client";

// Server-side counterpart to extension/lib/espnWrite.ts — same confirmed
// endpoint/header/body shapes (see that file's own doc comment: verified
// against two real captured requests, a lineup swap and a waiver add/drop,
// exported as HAR from an actual authenticated session).
//
// The one real difference from the extension's version, and the single
// biggest open question in this whole file: the extension's write is a
// REAL browser fetch — origin/referer/sec-fetch-*/sec-ch-ua/user-agent are
// all genuine, because the code runs inside ESPN's own tab. This is a
// server-to-server call impersonating that browser, using headers copied
// verbatim from a real capture. Whether ESPN's write endpoint (unlike its
// read endpoints, which need none of this) actually validates any of it is
// genuinely unconfirmed — the plan's approach is to try this as-is against
// a real, low-stakes transaction (a bench-to-bench swap) before building
// anything more elaborate in response to a failure that hasn't happened
// yet. See the implementation plan for the full reasoning.
//
// Worth being explicit about, not just here in a comment: fabricating
// browser-fingerprint headers to make a server request look like a specific
// real Chrome instance is a step beyond what this product does anywhere
// else (every other outbound ESPN call, read or write, alike, is either a
// genuine browser request or a bare Cookie header that ESPN's read hosts
// accept without complaint). It's still the user's own credentials acting
// only on their own team — same category of risk as the rest of this
// unofficial-API integration — but if ESPN's abuse detection ever reacts to
// this specific pattern, the consequence lands on the user's ESPN account,
// not on this product's infrastructure. Not a one-time launch risk; a
// standing characteristic of this file existing at all.

const WRITE_BASE_URL = "https://lm-api-writes.fantasy.espn.com/apis/v3/games/ffl";

// Copied verbatim from a real captured write request (see the implementation
// plan / scratchpad write_capture.json). platformVersion looks like an ESPN
// frontend build hash, not a stable constant — there is no live source for
// a fresh value server-side today (the browser extension harvests it
// opportunistically from whatever URL ESPN's own frontend happens to be
// calling, client-side only). Deliberately NOT wired up to auto-refresh
// from the extension yet — see the plan's reasoning for why that's a
// reactive fast-follow, not something to pre-build speculatively.
const BROWSER_FINGERPRINT_HEADERS = {
  "sec-ch-ua": '"Not=A?Brand";v="99", "Google Chrome";v="151", "Chromium";v="151"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"macOS"',
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36",
  "accept-language": "en-US,en;q=0.9",
};

function getPlatformVersion(): string {
  const v = process.env.ESPN_PLATFORM_VERSION;
  if (!v) throw new Error("ESPN_PLATFORM_VERSION is not configured.");
  return v;
}

export interface EspnLineupMoveItem {
  playerId: number;
  fromLineupSlotId: number;
  toLineupSlotId: number;
}

// Mirrors extension/lib/espnWrite.ts's EspnTransactionItem/Body exactly —
// same confirmed shape, both transaction types (ROSTER/LINEUP and WAIVER/
// ADD+DROP) go through the same envelope.
interface EspnTransactionItem {
  playerId: number;
  type: "LINEUP" | "ADD" | "DROP";
  fromLineupSlotId?: number;
  toLineupSlotId?: number;
  toTeamId?: number;
  fromTeamId?: number;
}

interface EspnTransactionBody {
  isLeagueManager: boolean;
  teamId: number;
  // FREEAGENT confirmed via a real captured successful add/drop of a
  // truly uncontested player — same envelope as WAIVER, but no bidAmount
  // key at all (not even null) and, per that same capture, ESPN executes
  // it instantly rather than ever queuing it.
  type: "ROSTER" | "WAIVER" | "FREEAGENT";
  memberId: string;
  scoringPeriodId: number;
  executionType: "EXECUTE" | "CANCEL";
  // Absent entirely for a CANCEL — confirmed against a real captured
  // cancellation, which sends no items array at all, just
  // relatedTransactionId.
  items?: EspnTransactionItem[];
  bidAmount?: number | null;
  relatedTransactionId?: string;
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

// Shared by both transaction types below — same URL/header/error-handling
// mechanics regardless of what's actually in the body, so that confirmed
// request shape lives in exactly one place.
async function postEspnTransaction(
  leagueId: string,
  seasonYear: number,
  body: EspnTransactionBody,
  auth: EspnAuth
): Promise<EspnTransactionResult> {
  const platformVersion = getPlatformVersion();
  const url = `${WRITE_BASE_URL}/seasons/${seasonYear}/segments/0/leagues/${leagueId}/transactions/?platformVersion=${platformVersion}`;

  const res = await fetch(url, {
    method: "POST",
    signal: AbortSignal.timeout(10_000),
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "x-fantasy-platform": "espn-fantasy-web",
      "x-fantasy-source": "kona",
      origin: "https://fantasy.espn.com",
      referer: "https://fantasy.espn.com/",
      "sec-fetch-site": "same-site",
      "sec-fetch-mode": "cors",
      "sec-fetch-dest": "empty",
      ...BROWSER_FINGERPRINT_HEADERS,
      Cookie: buildEspnCookieHeader(auth),
    },
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    throw new Error(extractEspnErrorMessage(data) ?? `ESPN rejected this move (status ${res.status}).`);
  }
  return data as EspnTransactionResult;
}

// ROSTER-type, LINEUP items — instant, always reversible.
export async function postEspnLineupTransaction(
  leagueId: string,
  seasonYear: number,
  teamId: number,
  scoringPeriodId: number,
  items: EspnLineupMoveItem[],
  auth: EspnAuth
): Promise<EspnTransactionResult> {
  return postEspnTransaction(
    leagueId,
    seasonYear,
    {
      isLeagueManager: false,
      teamId,
      type: "ROSTER",
      memberId: auth.swid,
      scoringPeriodId,
      executionType: "EXECUTE",
      items: items.map((i) => ({
        playerId: i.playerId,
        type: "LINEUP",
        fromLineupSlotId: i.fromLineupSlotId,
        toLineupSlotId: i.toLineupSlotId,
      })),
      // No bidAmount key at all — matches the extension's conditional
      // omission for ROSTER-type transactions.
    },
    auth
  );
}

// WAIVER-type, ADD (+ optional DROP) — for a player ESPN's own
// kona_player_info response marks status:"WAIVERS" (genuinely restricted
// by the league's waiver rules right now). Comes back isPending: true,
// processed on the league's scheduled day, days later.
//
// Previously this doc comment claimed an uncontested free-agent pickup
// also goes through this same WAIVER type, just executing instantly
// instead of pending — that was never actually confirmed, and a real
// captured request proved it wrong (ESPN rejected it: "Joe Burrow is not
// on waivers"). See postEspnFreeAgentTransaction below for that case.
// bidAmount: confirmed real for a genuine FAAB league via a real captured
// bid ({..., "bidAmount": 5}, response came back status:"PENDING" with the
// same bidAmount echoed back) — same envelope as the rotating-priority
// case, just a populated number instead of null. Caller passes null for a
// rotating-priority league (unchanged, still the only case ever confirmed
// to accept a null bidAmount) and a real dollar amount for FAAB.
export async function postEspnWaiverTransaction(
  leagueId: string,
  seasonYear: number,
  teamId: number,
  scoringPeriodId: number,
  addEspnPlayerId: number,
  dropEspnPlayerId: number | null,
  bidAmount: number | null,
  auth: EspnAuth
): Promise<EspnTransactionResult> {
  const items: EspnTransactionItem[] = [{ playerId: addEspnPlayerId, type: "ADD", toTeamId: teamId }];
  if (dropEspnPlayerId !== null) {
    items.push({ playerId: dropEspnPlayerId, type: "DROP", fromTeamId: teamId });
  }
  return postEspnTransaction(
    leagueId,
    seasonYear,
    {
      isLeagueManager: false,
      teamId,
      type: "WAIVER",
      memberId: auth.swid,
      scoringPeriodId,
      executionType: "EXECUTE",
      items,
      bidAmount,
    },
    auth
  );
}

// Raises (or lowers) the bid on a still-pending FAAB claim without
// cancelling and re-submitting it — confirmed against a real captured
// request: POST to a DIFFERENT path than the transactions endpoint above
// (teams/{teamId}/pendingTransactions/{id}), body is just {"bidAmount": N},
// and the response is the same full transaction object with status still
// "PENDING" and the new bidAmount echoed back.
export async function postEspnUpdateBidTransaction(
  leagueId: string,
  seasonYear: number,
  teamId: number,
  pendingTransactionId: string,
  bidAmount: number,
  auth: EspnAuth
): Promise<EspnTransactionResult> {
  const platformVersion = getPlatformVersion();
  const url = `${WRITE_BASE_URL}/seasons/${seasonYear}/segments/0/leagues/${leagueId}/teams/${teamId}/pendingTransactions/${pendingTransactionId}?platformVersion=${platformVersion}`;

  const res = await fetch(url, {
    method: "POST",
    signal: AbortSignal.timeout(10_000),
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "x-fantasy-platform": "espn-fantasy-web",
      "x-fantasy-source": "kona",
      origin: "https://fantasy.espn.com",
      referer: "https://fantasy.espn.com/",
      "sec-fetch-site": "same-site",
      "sec-fetch-mode": "cors",
      "sec-fetch-dest": "empty",
      ...BROWSER_FINGERPRINT_HEADERS,
      Cookie: buildEspnCookieHeader(auth),
    },
    body: JSON.stringify({ bidAmount }),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    throw new Error(extractEspnErrorMessage(data) ?? `ESPN rejected this bid update (status ${res.status}).`);
  }
  return data as EspnTransactionResult;
}

// FREEAGENT-type, ADD (+ optional DROP) — for a player ESPN's own
// kona_player_info response marks status:"FREEAGENT" (genuinely
// uncontested, not restricted by waivers at all). Confirmed against a
// real captured successful add/drop: executes instantly (isPending:
// false, status:"EXECUTED"), and critically, no bidAmount key at all —
// not even null, unlike WAIVER — sending one wasn't tested and isn't
// copied here on the theory that omitting an untested field is safer
// than guessing it's harmless.
export async function postEspnFreeAgentTransaction(
  leagueId: string,
  seasonYear: number,
  teamId: number,
  scoringPeriodId: number,
  addEspnPlayerId: number,
  dropEspnPlayerId: number | null,
  auth: EspnAuth
): Promise<EspnTransactionResult> {
  const items: EspnTransactionItem[] = [{ playerId: addEspnPlayerId, type: "ADD", toTeamId: teamId }];
  if (dropEspnPlayerId !== null) {
    items.push({ playerId: dropEspnPlayerId, type: "DROP", fromTeamId: teamId });
  }
  return postEspnTransaction(
    leagueId,
    seasonYear,
    {
      isLeagueManager: false,
      teamId,
      type: "FREEAGENT",
      memberId: auth.swid,
      scoringPeriodId,
      executionType: "EXECUTE",
      items,
    },
    auth
  );
}

// Cancels a still-pending WAIVER transaction — confirmed against a real
// captured cancellation (two, actually: both of a real pair of pending
// claims). No items array at all, just relatedTransactionId pointing at
// the pending transaction's own id. Only confirmed for WAIVER-type
// pending transactions; every ROSTER/LINEUP capture on hand so far
// executed instantly or failed outright, never pending, so there's
// nothing to cancel for that type as far as this project has actually
// seen. Not airtight enough to build nothing defensively on top of,
// though — callers of postEspnLineupTransaction (both the dashboard route
// and the autopilot decision loop) still check result.isPending and
// recover cleanly instead of assuming it can't happen.
export async function postEspnCancelTransaction(
  leagueId: string,
  seasonYear: number,
  teamId: number,
  scoringPeriodId: number,
  relatedTransactionId: string,
  auth: EspnAuth
): Promise<EspnTransactionResult> {
  return postEspnTransaction(
    leagueId,
    seasonYear,
    {
      isLeagueManager: false,
      teamId,
      type: "WAIVER",
      memberId: auth.swid,
      scoringPeriodId,
      executionType: "CANCEL",
      relatedTransactionId,
    },
    auth
  );
}

// Ported from extension/lib/espnWrite.ts verbatim, including its own
// caveat: this shape is best-effort, sniffed from ESPN's own bundle's
// error-handling code, not confirmed against a real failure response (every
// real capture on hand so far succeeded).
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

// world: "MAIN" — shares the real page's JS context, so this can observe
// data ESPN's own frontend already fetched while authenticated as the user,
// and (for roster-transaction writes, added later) issue requests that
// carry the user's real session cookies the same way ESPN's own frontend's
// requests do. Writes authenticate purely via the browser's own cookie jar
// for the request's target origin, same as every read here does — this
// still never touches espn_s2 (the actual session secret) directly.
//
// One narrow, deliberate exception: getMySwid() below reads the SWID
// cookie (a member-id, not a secret — ESPN's own frontend JS reads it too,
// which is why it isn't httpOnly) via document.cookie, an ordinary
// unprivileged page capability requiring no special permission. This
// exists to fix a real correctness bug: this file's other code (and
// downstream, useEspnRoster/espnParse) previously assumed whatever teamId
// showed up in the URL was always the signed-in user's own team, which
// broke the moment a user viewed a leaguemate's roster — suggestions and,
// worse, the write UI, rendered as if that other team belonged to them.
// Cross-referencing the real SWID against each team's owners[] (see
// espnParse.ts) is the fix. The value is used only for that local
// comparison and is never transmitted anywhere.
//
// Real network capture (Playwright, observing actual requests independent
// of any assumption baked into this file) confirmed the roster/draft/
// player-pool calls all go out as XMLHttpRequest, not fetch — ESPN's client
// library uses XHR for these. An earlier version of this file only patched
// window.fetch, which meant it was structurally incapable of ever seeing
// these responses regardless of injection timing. Both are patched now.
//
// Confirmed against a real live FAAB draft (leagueId 1914832491): the draft
// room opens no WebSocket at all — every mDraftDetail update observed came
// from this file's own pre-existing 20s roster poll (buildRosterPollUrl
// already requests that view), landing at an exact 20.000s cadence across
// five real captures. The WS relay below stays wired as reconnaissance —
// absent in this one session, not proven absent for every league/draft
// type — but polling is now confirmed sufficient on its own, not a
// fallback for an untested primary mechanism.
//
// The player-pool endpoint guessed here originally (a bare
// /seasons/{year}/players? path) never fired in the real capture. The real
// one is view=draftInit on the league endpoint — same URL family as
// mDraftDetail, and it carries BOTH draftDetail and the full player pool
// in one response, confirmed directly (1027 players, each already in the
// {id, player: {...}} shape extractPoolPlayers already expected). The old
// pattern is left in place rather than removed — harmless if it never
// matches anything, and not disproven for a page this session never
// visited.
import { isEspnWriteRequestMessage, buildEspnTransactionUrl, buildEspnUpdateBidUrl, ESPN_WRITE_HEADERS } from "@/lib/espnWrite";
import { isEspnFreeAgentRequestMessage, buildFreeAgentUrl, buildFreeAgentFilter } from "@/lib/espnFreeAgents";

// ESPN stamps every lm-api call (reads and writes alike) with this build-
// version query param. Harvested opportunistically off whatever URL comes
// through here rather than hardcoded, since it's a bundle hash that changes
// on every ESPN deploy — a value captured today would go stale.
let lastPlatformVersion: string | null = null;

function harvestPlatformVersion(url: string) {
  const value = /[?&]platformVersion=([^&]+)/.exec(url)?.[1];
  if (value) lastPlatformVersion = value;
}

// Real bug this fixed: pollRoster() below used to hardcode the current
// calendar year regardless of which season's roster was actually on
// screen. Viewing a past, closed season loaded correctly at first (ESPN's
// own frontend's fetch correctly targets whatever season you're actually
// viewing), then a few seconds later the first poll tick fetched THIS
// year's team for the same league/team id instead — silently swapping to
// a different, often-undrafted roster mid-session. seasonId is a real
// top-level field on every league-scoped response (confirmed against a
// real captured mRoster payload), so harvesting it the same opportunistic
// way as platformVersion makes polling self-correct to whatever season is
// actually being viewed instead of assuming "current year" is universal.
let lastSeasonId: string | null = null;

function harvestSeasonId(data: unknown) {
  if (typeof data === "object" && data !== null && "seasonId" in data) {
    const value = (data as { seasonId?: unknown }).seasonId;
    if (typeof value === "number" || typeof value === "string") lastSeasonId = String(value);
  }
}

// Exact view= set confirmed from a real captured mRoster request — kept
// verbatim rather than trimmed to only the views parseEspnRoster actually
// reads, since dropping one (e.g. mTeam, which owners[] — memberId — comes
// from) is unverified territory. Costs a slightly larger response, not
// correctness.
function buildRosterPollUrl(leagueId: string, teamId: string, season: string, platformVersion: string, extraViews: string[] = []): string {
  const views = ["mDraftDetail", "mLiveScoring", "mMatchupScore", "mPendingTransactions", "mPositionalRatings", "mRoster", "mSettings", "mTeam", "modular", "mNav", ...extraViews];
  const viewParams = views.map((v) => `view=${v}`).join("&");
  return `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${season}/segments/0/leagues/${leagueId}?rosterForTeamId=${teamId}&${viewParams}&platformVersion=${platformVersion}`;
}

// SWID is stored with braces, e.g. "{ABC-123-...}" — matches the exact
// format ESPN's own responses use for teams[].owners[] entries, confirmed
// against a real captured mRoster response, so no reformatting is needed
// for the direct string comparison in espnParse.ts.
function getMySwid(): string | null {
  const value = /(?:^|; )SWID=([^;]+)/.exec(document.cookie)?.[1];
  return value ? decodeURIComponent(value) : null;
}

function handlePayload(url: string, data: unknown) {
  harvestPlatformVersion(url);
  const isEspnLeagueCall = url.includes("lm-api-reads.fantasy.espn.com") && url.includes("/leagues/");
  if (isEspnLeagueCall) harvestSeasonId(data);

  if (isEspnLeagueCall && url.includes("view=mRoster")) {
    window.postMessage({ source: "fourth-and-long", type: "espn-roster", data, mySwid: getMySwid() }, "*");
  }

  if (isEspnLeagueCall && url.includes("view=mDraftDetail")) {
    window.postMessage({ source: "fourth-and-long", type: "espn-draft-detail", data }, "*");
  }

  // Confirmed real request: view=draftInit on the league endpoint. Carries
  // draftDetail (same shape as the mDraftDetail branch above) AND the full
  // draftable player pool in a single response — post both message types
  // from this one branch rather than requiring two separate requests to
  // ever fire.
  if (isEspnLeagueCall && url.includes("view=draftInit")) {
    window.postMessage({ source: "fourth-and-long", type: "espn-draft-detail", data }, "*");
    window.postMessage({ source: "fourth-and-long", type: "espn-player-pool", data }, "*");
  }

  // Draft picks reference ESPN's own numeric player ids, not ours — this
  // was the original (unconfirmed, never observed firing) guess at the
  // player-pool endpoint. Left in place in case some other flow uses it;
  // view=draftInit above is the one confirmed to actually carry this data
  // during a live draft.
  if (url.includes("lm-api-reads.fantasy.espn.com") && /\/seasons\/\d+\/players\?/.test(url)) {
    window.postMessage({ source: "fourth-and-long", type: "espn-player-pool", data }, "*");
  }
}

export default defineContentScript({
  matches: ["https://fantasy.espn.com/*"],
  world: "MAIN",
  // Installs before the page's own bundle runs, so even an XHR fired during
  // initial page bootstrap is caught.
  runAt: "document_start",
  main() {
    const originalFetch = window.fetch;

    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const response = await originalFetch(...args);
      const url = typeof args[0] === "string" ? args[0] : args[0] instanceof URL ? args[0].href : args[0].url;
      response
        .clone()
        .json()
        .then((data) => handlePayload(url, data))
        .catch(() => {});
      return response;
    };

    const XHRProto = XMLHttpRequest.prototype;
    const originalSend = XHRProto.send;

    XHRProto.send = function (this: XMLHttpRequest, ...args: Parameters<typeof XHRProto.send>) {
      this.addEventListener("load", () => {
        // responseURL is always the fully resolved absolute URL post-load,
        // unlike the (possibly relative) url passed to open().
        const url = this.responseURL || "";
        try {
          const data = JSON.parse(this.responseText);
          handlePayload(url, data);
        } catch {
          // Not JSON (or not readable) — not one of ours, ignore.
        }
      });
      return originalSend.apply(this, args);
    };

    // Draft-room reconnaissance: relay every WebSocket message the page
    // receives, tagged with the socket's URL, so a real draft session
    // reveals whether ESPN uses sockets for live pick updates at all (and
    // if so, what the payloads look like) instead of guessing.
    const OriginalWebSocket = window.WebSocket;
    window.WebSocket = new Proxy(OriginalWebSocket, {
      construct(target, args: ConstructorParameters<typeof WebSocket>) {
        const socket = new target(...args);
        socket.addEventListener("message", (event) => {
          window.postMessage(
            { source: "fourth-and-long", type: "espn-ws-message", url: String(args[0]), data: event.data },
            "*"
          );
        });
        return socket;
      },
    });

    // Roster-transaction writes (lineup swaps, add/drop) — isolated-world
    // React code can't fetch lm-api-writes itself with the user's session
    // attached (content-script fetches are subject to normal CORS; only
    // this MAIN-world context, running as the page's own script, gets
    // requests treated as same-site the way the real captured requests
    // this was built from were). Uses originalFetch, not the patched
    // window.fetch above, so this doesn't loop back through handlePayload —
    // it's a lm-api-writes URL, which none of that function's branches
    // match anyway, but going straight to the real fetch is more direct
    // than relying on that being the case.
    window.addEventListener("message", (event: MessageEvent) => {
      if (event.source !== window) return;
      if (!isEspnWriteRequestMessage(event.data)) return;
      const { requestId, leagueId, season, body, updateBid } = event.data;

      function respond(ok: boolean, status: number, data: unknown) {
        window.postMessage({ source: "fourth-and-long", type: "espn-write-response", requestId, ok, status, data }, "*");
      }

      if (!lastPlatformVersion) {
        respond(false, 0, { message: "Haven't seen any ESPN API traffic yet on this page — reload and try again." });
        return;
      }

      const url = updateBid
        ? buildEspnUpdateBidUrl(leagueId, season, updateBid.teamId, updateBid.pendingTransactionId, lastPlatformVersion)
        : buildEspnTransactionUrl(leagueId, season, lastPlatformVersion);
      originalFetch(url, {
        method: "POST",
        credentials: "include",
        headers: ESPN_WRITE_HEADERS,
        body: JSON.stringify(updateBid ? { bidAmount: updateBid.bidAmount } : body),
      })
        .then(async (response) => {
          const data = await response.json().catch(() => null);
          respond(response.ok, response.status, data);
        })
        .catch((err: unknown) => {
          respond(false, 0, { message: err instanceof Error ? err.message : "Network error." });
        });
    });

    // Free-agent/waiver-pool browsing (SyncedRosterPlan.tsx's free-agent
    // section) — same reasoning as the write listener above for why this
    // has to be a MAIN-world fetch: isolated-world content-script fetches
    // are subject to normal CORS, only this context (running as the page's
    // own script) gets the user's session cookies attached automatically.
    // GET, not a write, but still requires originalFetch + credentials for
    // the same reason.
    window.addEventListener("message", (event: MessageEvent) => {
      if (event.source !== window) return;
      if (!isEspnFreeAgentRequestMessage(event.data)) return;
      const { requestId, leagueId, season, scoringPeriodId, positionSlotId } = event.data;

      function respond(ok: boolean, data: unknown) {
        window.postMessage({ source: "fourth-and-long", type: "espn-freeagent-response", requestId, ok, data }, "*");
      }

      if (!lastPlatformVersion) {
        respond(false, { message: "Haven't seen any ESPN API traffic yet on this page — reload and try again." });
        return;
      }

      const url = buildFreeAgentUrl(leagueId, season, scoringPeriodId, lastPlatformVersion);
      originalFetch(url, {
        credentials: "include",
        headers: {
          accept: "application/json",
          "x-fantasy-filter": buildFreeAgentFilter(positionSlotId, scoringPeriodId),
          "x-fantasy-platform": "espn-fantasy-web",
          "x-fantasy-source": "kona",
        },
      })
        .then((response) => response.json())
        .then((data) => respond(true, data))
        .catch((err: unknown) => {
          respond(false, { message: err instanceof Error ? err.message : "Network error." });
        });
    });

    // Keeps the roster fresh even when a change didn't come from us — e.g.
    // the user edits their lineup directly in ESPN's own UI, which fires
    // ESPN's own write request but doesn't necessarily re-issue the full
    // mRoster fetch this extension depends on (ESPN's frontend updates its
    // own React state straight from the transaction response, not a fresh
    // GET). Polling the same read endpoint ESPN's own frontend uses, on the
    // same page-context/cookie-attachment basis as everything else here, is
    // the only way to notice that. Response goes through the same
    // handlePayload dispatch as an organically-observed fetch —
    // useEspnRoster (isolated world) can't tell the difference between an
    // espn-roster message that came from a real page fetch and one that
    // came from this poll, so nothing else needed to change to support it.
    function pollRoster(extraViews: string[] = []) {
      const params = new URL(location.href).searchParams;
      const leagueId = params.get("leagueId");
      const teamId = params.get("teamId");
      if (!leagueId || !teamId || !lastPlatformVersion) return;
      // Falls back to the calendar year only if no real response has been
      // seen yet at all (e.g. polling somehow fires before the page's own
      // initial fetch lands) — should be rare, since the poll interval is
      // 20s and an organic fetch is what populates the sidebar in the
      // first place.
      const season = lastSeasonId ?? String(new Date().getFullYear());
      const url = buildRosterPollUrl(leagueId, teamId, season, lastPlatformVersion, extraViews);
      originalFetch(url, { credentials: "include" })
        .then((response) => response.json())
        .then((data) => handlePayload(url, data))
        .catch(() => {
          // Transient failure — next tick tries again. Never surfaced as an
          // error; the sidebar just keeps showing its last-known-good state.
        });
    }

    const POLL_INTERVAL_MS = 20000;
    setInterval(pollRoster, POLL_INTERVAL_MS);
    // Catches "switched away to edit on ESPN in another tab, switched back"
    // without waiting up to a full interval.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") pollRoster();
    });

    // Real bug this fixes: espn-draft.content.tsx's live picks tracking
    // relied entirely on the fantasydraft.espn.com WebSocket's SELECTED
    // events, with this same 20s pollRoster() as its only reconciliation.
    // A single missed/late WS message (a brief disconnect, a burst of
    // fast autodrafted picks, the tab losing focus) left it permanently
    // wrong for the rest of the draft — not just briefly stale, since
    // there was nothing forcing a resync sooner than the next 20s tick,
    // and by then the wrong "N picks until you" and "go get X" (for a
    // player who'd already been taken) had already been shown. Reusing
    // the exact same already-confirmed pollRoster/buildRosterPollUrl
    // rather than inventing a lighter draft-only URL — the risk of a new
    // untested request shape outweighs the modest payload savings from
    // trimming unused views, and this is deliberately more aggressive
    // than anything ESPN's own client does (confirmed: their own draft
    // room never polls faster than the ambient 20s tick above) because
    // recommending an already-drafted player is a worse failure than a
    // few extra requests a second.
    //
    // Second real bug, confirmed via a live user report (a whole real
    // draft where "top picks" NEVER removed anyone, from pick #1 onward):
    // this poll only ever requested view=mDraftDetail, which carries the
    // pick schedule (who picked what) but NOT the player pool needed to
    // turn a picked playerId into a name — espn-draft.content.tsx's
    // draftedNames filter (lib/entrypoints/espn-draft.content.tsx) can
    // only exclude a drafted player from the board once it knows that
    // player's name, which it looks up from a pool populated ONLY by a
    // separate, one-time organic view=draftInit response. If that single
    // message is missed — a real, plausible race: the pool-populating
    // listener lives in a separate content script that has to mount and
    // attach its own message listener before that one-time response
    // lands — the pool stays empty for the rest of the draft and NOTHING
    // ever gets filtered, matching the reported symptom exactly. Adding
    // draftInit to this same already-confirmed, already-polling request
    // (not a new URL shape — one more `view=` param on the exact request
    // already proven to work) means the pool self-heals every 4s even if
    // the original one-time message was lost, instead of depending on it
    // succeeding exactly once with no retry.
    const DRAFT_POLL_INTERVAL_MS = 4000;
    setInterval(() => {
      if (location.pathname.includes("/football/draft")) pollRoster(["draftInit"]);
    }, DRAFT_POLL_INTERVAL_MS);
  },
});

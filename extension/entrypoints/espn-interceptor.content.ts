// world: "MAIN" — shares the real page's JS context, so this can patch the
// page's own window.fetch (and, for the draft room, WebSocket) to observe
// data it already receives while authenticated as the user. This is the
// whole point of the ESPN integration: we never touch espn_s2/SWID at all,
// we just read data ESPN's own frontend already fetched. Confirmed for real
// against a live authenticated session that the roster page requests
// exactly the mRoster host+view combination below.
//
// mDraftDetail and the WebSocket relay are NOT yet confirmed against a real
// live draft — ESPN's real draft-room mechanism (fetch polling vs. a live
// socket) is unconfirmed per the research that went into this plan, so both
// mechanisms are wired defensively. Whichever one actually carries live
// pick data will show up in practice; the other stays dormant and harmless.
export default defineContentScript({
  matches: ["https://fantasy.espn.com/*"],
  world: "MAIN",
  main() {
    const originalFetch = window.fetch;

    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const response = await originalFetch(...args);

      const url = typeof args[0] === "string" ? args[0] : args[0] instanceof URL ? args[0].href : args[0].url;
      const isEspnLeagueCall = url.includes("lm-api-reads.fantasy.espn.com") && url.includes("/leagues/");

      if (isEspnLeagueCall && url.includes("view=mRoster")) {
        response
          .clone()
          .json()
          .then((data) => {
            window.postMessage({ source: "fourth-and-long", type: "espn-roster", data }, "*");
          })
          .catch(() => {});
      }

      if (isEspnLeagueCall && url.includes("view=mDraftDetail")) {
        response
          .clone()
          .json()
          .then((data) => {
            window.postMessage({ source: "fourth-and-long", type: "espn-draft-detail", data }, "*");
          })
          .catch(() => {});
      }

      // Draft picks reference ESPN's own numeric player ids, not ours — this
      // is the full player-pool endpoint (confirmed real URL from an
      // earlier captured page load: .../seasons/{year}/players?...) that
      // resolves an id to a name/position/team, needed to cross-reference a
      // pick against our own sleeper_player_id space.
      if (url.includes("lm-api-reads.fantasy.espn.com") && /\/seasons\/\d+\/players\?/.test(url)) {
        response
          .clone()
          .json()
          .then((data) => {
            window.postMessage({ source: "fourth-and-long", type: "espn-player-pool", data }, "*");
          })
          .catch(() => {});
      }

      return response;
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
  },
});

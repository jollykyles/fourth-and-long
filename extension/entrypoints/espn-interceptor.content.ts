// world: "MAIN" — shares the real page's JS context, so this can patch the
// page's own window.fetch to observe responses it already receives while
// authenticated as the user. This is the whole point of the ESPN
// integration: we never touch espn_s2/SWID at all, we just read data ESPN's
// own frontend already fetched. Confirmed for real against a live
// authenticated session that the page requests exactly this host+view
// combination when rendering a team roster page.
export default defineContentScript({
  matches: ["https://fantasy.espn.com/*"],
  world: "MAIN",
  main() {
    const originalFetch = window.fetch;

    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const response = await originalFetch(...args);

      const url = typeof args[0] === "string" ? args[0] : args[0] instanceof URL ? args[0].href : args[0].url;
      if (url.includes("lm-api-reads.fantasy.espn.com") && url.includes("/leagues/") && url.includes("view=mRoster")) {
        response
          .clone()
          .json()
          .then((data) => {
            window.postMessage({ source: "fourth-and-long", type: "espn-roster", data }, "*");
          })
          .catch(() => {});
      }

      return response;
    };
  },
});

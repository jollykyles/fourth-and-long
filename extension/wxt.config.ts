import { defineConfig } from "wxt";

// See https://wxt.dev/api/config.html
//
// Backend host is 4thandlong.gg (see lib/config.ts's WEB_APP_URL) —
// localhost:3000 stays listed alongside it purely for local dev against a
// dev server, never used by a real packaged build.
export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "4th & Long",
    description: "Start/sit reasoning, right on your ESPN roster page.",
    // webNavigation: ESPN's fantasy app is a single-page app — navigating
    // between pages inside it (draft room -> roster, switching leagues)
    // uses the History API, not a real browser navigation, so ordinary
    // content-script injection never re-fires. onHistoryStateUpdated is the
    // extension API built specifically to observe that (patching
    // history.pushState from an isolated-world content script does NOT
    // intercept calls made in the page's own main-world JS — confirmed by
    // direct testing, worlds are more separated than that for this API).
    // cookies: only ever read for fantasy.espn.com/espn.com (see
    // host_permissions below), and only from background.ts's Auto-Pilot
    // consent handler — never from a content script, never for any other
    // site. This is the extension's single most sensitive permission;
    // Chrome Web Store review scrutinizes it specifically because it's the
    // mechanism session-cookie-theft malware uses. What makes this
    // legitimate rather than that: it only fires after a user-initiated,
    // explicit consent screen (app/(app)/extension/autopilot-connect on the
    // web app) describing exactly what's collected and why, matching the
    // extension's single stated purpose (fantasy roster management).
    permissions: ["storage", "webNavigation", "cookies"],
    host_permissions: [
      "https://fantasy.espn.com/*",
      "https://lm-api-reads.fantasy.espn.com/*",
      "https://lm-api-writes.fantasy.espn.com/*",
      "https://sleeper.com/*",
      "https://api.sleeper.app/*",
      "https://4thandlong.gg/*",
      "http://localhost:3000/*",
    ],
    externally_connectable: {
      matches: ["https://4thandlong.gg/*", "http://localhost/*", "http://localhost:3000/*"],
    },
  },
});

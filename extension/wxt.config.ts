import { defineConfig } from "wxt";

// See https://wxt.dev/api/config.html
//
// Backend host is localhost:3000 for now (matches the web app's current
// dev-only deployment state — no production domain yet). Swap every
// localhost:3000 reference here for the real domain once the web app is
// deployed.
export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "Fourth & Long",
    description: "Start/sit reasoning, right on your ESPN or Sleeper roster page.",
    permissions: ["storage"],
    host_permissions: [
      "https://fantasy.espn.com/*",
      "https://lm-api-reads.fantasy.espn.com/*",
      "https://sleeper.com/*",
      "https://api.sleeper.app/*",
      "http://localhost:3000/*",
    ],
    externally_connectable: {
      matches: ["http://localhost/*", "http://localhost:3000/*"],
    },
  },
});

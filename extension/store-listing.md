# Chrome Web Store listing — draft

Everything here is copy-paste-ready for the Chrome Web Store Developer
Dashboard (https://chrome.google.com/webstore/devconsole). What's NOT
included, because it can't be produced without a real browser session:
screenshots, and the actual submission click. See "What's left" at the
bottom.

## Store listing fields

**Name:** 4th & Long

**Category:** Sports (or "Productivity" if Sports isn't offered as a
top-level category in your region — Sports is the better fit if available)

**Short description** (132 char max):
> Real start/sit reasoning and Auto-Pilot lineup management, right on your ESPN fantasy football roster page.

**Detailed description:**
> 4th & Long adds a live sidebar to your ESPN fantasy football team page with real start/sit reasoning — grounded in actual practice reports, snap-share trends, and breaking NFL news, not a static preseason projection.
>
> - See exactly why a player's a start, a sit, or a real toss-up, with the specific signals behind the call.
> - Get notified when a recommendation changes — an up/down trend arrow shows when new information (an injury, a role change) flips a verdict.
> - Browse and act on waiver-wire suggestions and free agents without leaving the ESPN page.
> - Optionally turn on Auto-Pilot ($5/mo) and let it manage your lineup and waivers automatically, with a full audit log of every move and why it was made.
>
> Requires a free 4th & Long account. ESPN leagues only.

**Single purpose description** (required by the CWS review form):
> This extension's single purpose is to display AI-generated start/sit reasoning and lineup/waiver recommendations for the user's own ESPN fantasy football team, sourced from the user's 4th & Long account, directly on the ESPN fantasy football website — and, only with the user's explicit opt-in, to execute lineup and waiver moves the user has approved.

**Privacy policy URL:**
> https://4thandlong.gg/privacy

## Permission justifications

Paste these into the CWS "permissions justification" fields — reviewers
reject submissions that don't have one per sensitive permission.

- **`cookies`** — Reads the espn_s2/SWID session cookies for
  fantasy.espn.com only, and only once, after the user completes an
  explicit on-page consent screen (not silently, not on page load, not for
  any other site). This is how the extension authenticates to ESPN's own
  (unofficial, cookie-based) fantasy API on the user's behalf, since ESPN
  provides no OAuth or API-key mechanism for third-party fantasy tools.
- **`webNavigation`** — ESPN's fantasy app is a single-page app; navigating
  between its own pages (e.g. draft room → roster, switching teams) uses
  the History API, not a real browser navigation, so ordinary content-script
  injection never re-fires. This permission is used solely to detect those
  in-app navigations (via onHistoryStateUpdated) so the sidebar reloads its
  data for the team/league actually being viewed.
- **`storage`** — Used to store the user's 4th & Long auth token locally
  (chrome.storage) after they connect their account, and to persist small
  UI state (which sidebar tab was last open, which prompts were dismissed).
- **Host permissions (`fantasy.espn.com`, `lm-api-reads.fantasy.espn.com`,
  `lm-api-writes.fantasy.espn.com`)** — Required to inject the sidebar
  into ESPN's fantasy football pages and to call ESPN's own fantasy API
  (read and, only with explicit Auto-Pilot opt-in, write) on the user's
  behalf.
- **Host permissions (`sleeper.com`, `api.sleeper.app`)** — Legacy,
  read-only support for viewing a Sleeper league's roster; no write
  capability exists for Sleeper. (4th & Long's active development focus is
  ESPN-only going forward — flagging in case you want to drop these two
  hosts and the Sleeper-viewing feature before submitting, which would
  also shrink the permissions footprint reviewers scrutinize.)
- **Host permission (`4thandlong.gg`)** — The extension's own backend;
  used for every authenticated API call (fetching recommendations, roster
  data, executing approved moves) and for the auth handoff from the web
  app (`externally_connectable`).

## What's left (needs you, not me)

1. **Register a Chrome Web Store developer account** at
   https://chrome.google.com/webstore/devconsole if you don't have one —
   one-time $5 fee, your Google account.
2. **Take 1–5 screenshots**, 1280×800 or 640×400 PNG/JPEG, no alpha
   channel. Best shots: the sidebar open on a real ESPN roster page
   showing a start/sit badge expanded with its reasoning, the waiver
   suggestions section, and the Auto-Pilot audit log / activity feed if
   you have one with real entries. (I can't capture these myself — no
   browser available in this environment.)
3. **Build the review package**: from `extension/`, run `npm run zip` —
   produces the .zip Chrome Web Store review requires, using the version
   just bumped to 1.0.0 in `package.json`.
4. **Icon**: already present (`public/icon/128.png` etc.) — CWS also wants
   a 128×128 store icon on the listing page itself; the same file works.
5. Paste in the fields above, upload the zip + screenshots, submit for
   review. Review typically takes a few days to ~2 weeks for a new
   extension, longer if it gets flagged for the `cookies` permission —
   the justification above is written to pre-empt that.

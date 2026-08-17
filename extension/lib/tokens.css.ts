import { browser } from "#imports";

// "Coach's whiteboard" design tokens — shared between the popup and every
// injected (Shadow DOM) card, so both surfaces stay visually consistent.
// A function, not a static string, because the font file needs an absolute
// chrome-extension:// URL (browser.runtime.getURL) to resolve correctly
// from inside a page injected into someone else's site (fantasy.espn.com,
// sleeper.com) — a plain "/fonts/..." path resolves against the *host
// page's* origin there, not the extension's.
export function getTokensCss(): string {
  const displayFontUrl = browser.runtime.getURL("/fonts/big-shoulders-800.woff2" as never);

  return `
    @font-face {
      font-family: "Fourth Display";
      src: url("${displayFontUrl}") format("woff2");
      font-weight: 800;
      font-style: normal;
      font-display: swap;
    }

    /* :host matches when this stylesheet lives inside a ShadowRoot (the
       injected on-page cards); :root matches when it's a plain document
       (the popup). Only one ever applies in a given context — listing both
       means this one token block works correctly in either. */
    :host,
    :root {
      --board: #12211C;
      --board-raised: #1B2F27;
      --chalk: #F4F1E8;
      --chalk-dim: #B9C4BC;
      --accent-o: #F2A93B;
      --accent-x: #D65B4A;
      --wire: rgba(244, 241, 232, 0.14);
      --radius: 10px;
      --font-display: "Fourth Display", ui-sans-serif, system-ui, sans-serif;
      --font-body: ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif;
      color-scheme: dark;
    }
  `;
}

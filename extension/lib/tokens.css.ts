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
       means this one token block works correctly in either. Kept
       byte-identical to the web app's app/globals.css :root block
       (extended with the same additions) so the extension and the web
       dashboard are one visual product, not two. */
    :host,
    :root {
      --board-deep: #0A1712;
      --board: #12211C;
      --board-raised: #1B2F27;
      --board-raised-hover: #223A30;
      --chalk: #F4F1E8;
      --chalk-dim: #B9C4BC;
      --chalk-faint: #7C8981;
      --accent-o: #F2A93B;
      --accent-o-dim: rgba(242, 169, 59, 0.14);
      --accent-o-glow: rgba(242, 169, 59, 0.35);
      --accent-x: #D65B4A;
      --accent-x-dim: rgba(214, 91, 74, 0.14);
      --accent-good: #6FB98F;
      --accent-good-dim: rgba(111, 185, 143, 0.14);
      --wire: rgba(244, 241, 232, 0.14);
      --wire-strong: rgba(244, 241, 232, 0.26);
      --radius: 10px;
      --radius-lg: 18px;
      --font-display: "Fourth Display", ui-sans-serif, system-ui, sans-serif;
      --font-body: ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif;
      color-scheme: dark;
    }

    ::selection {
      background: var(--accent-o);
      color: var(--board-deep);
    }

    /* Shared animation vocabulary — every content-script component reaches
       for these named classes instead of inventing its own easing/duration,
       same as app/globals.css's identical set on the web side. */
    @keyframes fourthAndLongPopIn {
      from { transform: scale(0.85); opacity: 0; }
      to { transform: scale(1); opacity: 1; }
    }
    @keyframes fourthAndLongPoofOut {
      from { transform: scale(1) rotate(0deg); opacity: 1; }
      to { transform: scale(0.6) rotate(8deg); opacity: 0; }
    }
    @keyframes fourthFadeUp {
      from { opacity: 0; transform: translateY(8px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @keyframes fourthShimmer {
      from { background-position: -200% 0; }
      to { background-position: 200% 0; }
    }
    @keyframes fourthGlowPulse {
      0%, 100% { box-shadow: 0 0 0 0 var(--accent-o-glow); }
      50% { box-shadow: 0 0 0 6px transparent; }
    }
    .animate-pop-in { animation: fourthAndLongPopIn 220ms cubic-bezier(0.34,1.56,0.64,1) both; }
    .animate-fade-up { animation: fourthFadeUp 420ms cubic-bezier(0.16,1,0.3,1) both; }
    .animate-glow-pulse { animation: fourthGlowPulse 2.2s ease-in-out infinite; }
    .skeleton {
      background: linear-gradient(90deg, var(--board-raised) 25%, var(--board-raised-hover) 50%, var(--board-raised) 75%);
      background-size: 200% 100%;
      animation: fourthShimmer 1.6s ease-in-out infinite;
    }
    .stagger-children > * { animation: fourthFadeUp 380ms cubic-bezier(0.16,1,0.3,1) both; }
    .stagger-children > *:nth-child(1) { animation-delay: 0ms; }
    .stagger-children > *:nth-child(2) { animation-delay: 30ms; }
    .stagger-children > *:nth-child(3) { animation-delay: 60ms; }
    .stagger-children > *:nth-child(4) { animation-delay: 90ms; }
    .stagger-children > *:nth-child(5) { animation-delay: 120ms; }
    .stagger-children > *:nth-child(n + 6) { animation-delay: 150ms; }

    @keyframes spin { to { transform: rotate(360deg); } }
    .animate-spin { animation: spin 900ms linear infinite; }
  `;
}

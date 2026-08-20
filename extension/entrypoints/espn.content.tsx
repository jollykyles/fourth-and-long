import { createShadowRootUi } from "#imports";
import ReactDOM from "react-dom/client";
import { getTokensCss } from "@/lib/tokens.css";
import { Sidebar } from "@/components/Sidebar";

// Reads leagueId/teamId straight from the URL — confirmed for real that
// ESPN's own "my team" page uses fantasy.espn.com/football/team?leagueId=
// X&teamId=Y, so no owner/SWID matching is needed to know which team is the
// user's own; ESPN's own navigation already puts you on your team's page
// with your team's id right there in the URL. Mounts unconditionally (not
// gated on those params being present at injection time) because ESPN's
// app is a single-page app — the first real page load that injects this
// script might not be a team page at all, and Sidebar's own
// useEspnUrlParam calls pick up leagueId/teamId reactively whenever the
// user navigates to one in-app afterward.
export default defineContentScript({
  matches: ["https://fantasy.espn.com/*"],
  // The draft room lives under /football/draft*, which this broad pattern
  // would otherwise also match — that produced two overlapping floating
  // panels stacked at the same fixed position during a real test draft,
  // with this panel sitting on top and eating every click. espn-draft.content.tsx
  // owns that URL exclusively with its own dedicated live-draft assistant.
  excludeMatches: ["https://fantasy.espn.com/football/draft*"],
  cssInjectionMode: "ui",

  async main(ctx) {
    const ui = await createShadowRootUi(ctx, {
      name: "fourth-and-long-espn-panel",
      position: "overlay",
      alignment: "bottom-right",
      zIndex: 2147483647,
      css: getTokensCss(),
      onMount: (container) => {
        const root = ReactDOM.createRoot(container);
        root.render(<Sidebar />);
        return root;
      },
      onRemove: (root) => root?.unmount(),
    });

    ui.mount();
  },
});

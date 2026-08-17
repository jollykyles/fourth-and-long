import { createShadowRootUi } from "#imports";
import ReactDOM from "react-dom/client";
import { useEffect, useState } from "react";
import { getTokensCss } from "@/lib/tokens.css";
import { callBackground } from "@/lib/messages";
import { withTimeout } from "@/lib/withTimeout";
import { parseEspnRoster, type EspnParsedPlayer } from "@/lib/espnParse";
import { FloatingPanel } from "@/components/FloatingPanel";
import { RosterPanelList, type PanelPlayer } from "@/components/RosterPanelList";
import type { RosterFlagResult } from "@/lib/backendApi";

function EspnPanel({ teamId }: { teamId: number }) {
  const [players, setPlayers] = useState<PanelPlayer[] | null>(null);
  const [season, setSeason] = useState<string | null>(null);
  const [seasonType, setSeasonType] = useState<string | null>(null);
  const [week, setWeek] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let settled = false;

    // The interceptor only fires when ESPN's own page happens to fetch the
    // roster view — if it already had that response cached, or the user's
    // on a page that doesn't trigger it, no message ever arrives. Without a
    // timeout this sat in "Loading…" forever with no way to tell what
    // happened; a resolvable-looking issue is a much better failure than a
    // silent hang.
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        setError("Couldn't find your roster data. Try refreshing this page (Team → Roster).");
      }
    }, 8000);

    async function resolveFlags(roster: EspnParsedPlayer[]) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        const flags = await withTimeout(
          callBackground<{
            results: RosterFlagResult[];
            signalsSeason: string | null;
            signalsWeek: number | null;
            signalsSeasonType: string | null;
          }>({
            type: "backend:rosterFlags",
            players: roster.map((p) => ({ name: p.name, team: p.team, position: p.position })),
          }),
          10000,
          "Couldn't reach Fourth & Long's servers."
        );
        setPlayers(flags.results);
        setSeason(flags.signalsSeason);
        setSeasonType(flags.signalsSeasonType);
        setWeek(flags.signalsWeek);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      }
    }

    function onMessage(event: MessageEvent) {
      if (event.source !== window) return;
      if (event.data?.source !== "fourth-and-long" || event.data?.type !== "espn-roster") return;

      const parsed = parseEspnRoster(event.data.data, teamId);
      if (!parsed) return;
      resolveFlags(parsed);
    }

    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timeout);
    };
  }, [teamId]);

  return (
    <FloatingPanel platform="espn">
      {error && <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{error}</p>}
      {!error && players === null && (
        <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>
      )}
      {!error && players !== null && (
        <RosterPanelList players={players} season={season} seasonType={seasonType} week={week} />
      )}
    </FloatingPanel>
  );
}

// Reads leagueId/teamId straight from the URL — confirmed for real that
// ESPN's own "my team" page uses fantasy.espn.com/football/team?leagueId=
// X&teamId=Y, so no owner/SWID matching is needed to know which team is the
// user's own; ESPN's own navigation already puts you on your team's page
// with your team's id right there in the URL.
export default defineContentScript({
  matches: ["https://fantasy.espn.com/*"],
  cssInjectionMode: "ui",

  async main(ctx) {
    const teamId = Number(new URL(location.href).searchParams.get("teamId"));
    if (!teamId) return; // not on a specific team's page — nothing to show

    const ui = await createShadowRootUi(ctx, {
      name: "fourth-and-long-espn-panel",
      position: "overlay",
      alignment: "bottom-right",
      zIndex: 2147483647,
      css: getTokensCss(),
      onMount: (container) => {
        const root = ReactDOM.createRoot(container);
        root.render(<EspnPanel teamId={teamId} />);
        return root;
      },
      onRemove: (root) => root?.unmount(),
    });

    ui.mount();
  },
});

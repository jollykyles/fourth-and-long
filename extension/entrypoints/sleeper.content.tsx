import { createShadowRootUi } from "#imports";
import ReactDOM from "react-dom/client";
import { getTokensCss } from "@/lib/tokens.css";
import { sleeperLeagueStorage } from "@/lib/leagueStorage";
import { callBackground } from "@/lib/messages";
import { FloatingPanel } from "@/components/FloatingPanel";
import { RosterPanelList, type PanelPlayer } from "@/components/RosterPanelList";
import type { SleeperRoster } from "@/lib/sleeperApi";
import type { RosterFlagResult } from "@/lib/backendApi";
import { useEffect, useState } from "react";

function SleeperPanel({ leagueId, rosterId }: { leagueId: string; rosterId: number }) {
  const [players, setPlayers] = useState<PanelPlayer[] | null>(null);
  const [season, setSeason] = useState<string | null>(null);
  const [week, setWeek] = useState<number | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const rosters = await callBackground<SleeperRoster[]>({
          type: "sleeper:getLeagueRosters",
          leagueId,
        });
        const roster = rosters.find((r) => r.roster_id === rosterId);
        const playerIds = roster?.players ?? [];

        const flags = await callBackground<{
          results: RosterFlagResult[];
          signalsSeason: string | null;
          signalsWeek: number | null;
        }>({
          type: "backend:rosterFlags",
          players: playerIds.map((id) => ({ sleeperPlayerId: id })),
        });

        setPlayers(flags.results);
        setSeason(flags.signalsSeason);
        setWeek(flags.signalsWeek);
      } catch {
        setPlayers([]);
      }
    })();
  }, [leagueId, rosterId]);

  return (
    <FloatingPanel platform="sleeper">
      {players === null ? (
        <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>
      ) : (
        <RosterPanelList players={players} season={season} week={week} />
      )}
    </FloatingPanel>
  );
}

export default defineContentScript({
  matches: ["https://sleeper.com/*"],
  cssInjectionMode: "ui",

  async main(ctx) {
    const league = await sleeperLeagueStorage.getValue();
    if (!league) return; // nothing connected — stay invisible, no clutter

    const ui = await createShadowRootUi(ctx, {
      name: "fourth-and-long-sleeper-panel",
      position: "overlay",
      alignment: "bottom-right",
      zIndex: 2147483647,
      css: getTokensCss(),
      onMount: (container) => {
        const root = ReactDOM.createRoot(container);
        root.render(<SleeperPanel leagueId={league.leagueId} rosterId={league.rosterId} />);
        return root;
      },
      onRemove: (root) => root?.unmount(),
    });

    ui.mount();
  },
});

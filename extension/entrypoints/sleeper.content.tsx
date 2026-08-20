import { createShadowRootUi } from "#imports";
import ReactDOM from "react-dom/client";
import { getTokensCss } from "@/lib/tokens.css";
import { sleeperLeagueStorage } from "@/lib/leagueStorage";
import { callBackground } from "@/lib/messages";
import { withTimeout } from "@/lib/withTimeout";
import { FloatingPanel } from "@/components/FloatingPanel";
import { RosterPanelList, type PanelPlayer } from "@/components/RosterPanelList";
import type { SleeperRoster } from "@/lib/sleeperApi";
import type { RosterFlagResult } from "@/lib/backendApi";
import { useEffect, useState } from "react";

function SleeperPanel({ leagueId, rosterId }: { leagueId: string; rosterId: number }) {
  const [players, setPlayers] = useState<PanelPlayer[] | null>(null);
  const [season, setSeason] = useState<string | null>(null);
  const [seasonType, setSeasonType] = useState<string | null>(null);
  const [week, setWeek] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const rosters = await withTimeout(
          callBackground<SleeperRoster[]>({ type: "sleeper:getLeagueRosters", leagueId }),
          10000,
          "Sleeper didn't respond in time."
        );
        const roster = rosters.find((r) => r.roster_id === rosterId);
        const playerIds = roster?.players ?? [];

        const flags = await withTimeout(
          callBackground<{
            results: RosterFlagResult[];
            signalsSeason: string | null;
            signalsWeek: number | null;
            signalsSeasonType: string | null;
          }>({ type: "backend:rosterFlags", players: playerIds.map((id) => ({ sleeperPlayerId: id })) }),
          10000,
          "Couldn't reach 4th & Long's servers."
        );

        setPlayers(flags.results);
        setSeason(flags.signalsSeason);
        setSeasonType(flags.signalsSeasonType);
        setWeek(flags.signalsWeek);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      }
    })();
  }, [leagueId, rosterId]);

  return (
    <FloatingPanel platform="sleeper">
      {error && <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{error}</p>}
      {!error && players === null && (
        <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>
      )}
      {!error && players !== null && (
        <RosterPanelList
          players={players}
          season={season}
          seasonType={seasonType}
          week={week}
          onPlanDraft={() => callBackground({ type: "openDraftBoard" }).catch(() => {})}
        />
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

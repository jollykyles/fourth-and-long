import { useState } from "react";
import { CloseCallBadge } from "@/components/CloseCallBadge";
import { ReasoningCard, type Verdict } from "@/components/ReasoningCard";
import { callBackground } from "@/lib/messages";

export interface PanelPlayer {
  sleeperPlayerId: string | null;
  name: string | null;
  position: string | null;
  team: string | null;
  isCloseCall: boolean;
}

interface RosterPanelListProps {
  players: PanelPlayer[];
  season: string | null;
  week: number | null;
}

export function RosterPanelList({ players, season, week }: RosterPanelListProps) {
  const closeCalls = players.filter((p) => p.isCloseCall);

  if (!season || !week) {
    return (
      <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>
        No live signals yet — check back once the season&apos;s underway.
      </p>
    );
  }

  if (closeCalls.length === 0) {
    return (
      <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>
        No close calls on your roster this week.
      </p>
    );
  }

  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10 }}>
      {closeCalls.map((p) => (
        <PlayerRow key={p.sleeperPlayerId} player={p} season={season} week={week} />
      ))}
    </ul>
  );
}

function PlayerRow({ player, season, week }: { player: PanelPlayer; season: string; week: number }) {
  const [expanded, setExpanded] = useState(false);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [reasoning, setReasoning] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetched, setFetched] = useState(false);

  async function toggle() {
    if (!expanded && !fetched && player.sleeperPlayerId) {
      setLoading(true);
      try {
        const data = await callBackground<{ recommendation: { verdict: Verdict; reasoning_markdown: string } | null }>({
          type: "backend:recommendation",
          sleeperPlayerId: player.sleeperPlayerId,
          season,
          week,
        });
        setVerdict(data.recommendation?.verdict ?? null);
        setReasoning(data.recommendation?.reasoning_markdown ?? null);
      } catch {
        setVerdict(null);
        setReasoning(null);
      } finally {
        setFetched(true);
        setLoading(false);
      }
    }
    setExpanded((e) => !e);
  }

  return (
    <li>
      <div style={{ display: "flex", alignItems: "center", color: "var(--chalk)", fontSize: 13 }}>
        <span>
          {player.name}
          <span style={{ color: "var(--chalk-dim)", marginLeft: 6 }}>
            {player.position} {player.team ? `· ${player.team}` : ""}
          </span>
        </span>
        <CloseCallBadge expanded={expanded} onToggle={toggle} />
      </div>
      {expanded && <ReasoningCard verdict={verdict} reasoningMarkdown={reasoning} loading={loading} />}
    </li>
  );
}

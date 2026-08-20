import { useState } from "react";
import { CloseCallBadge } from "@/components/CloseCallBadge";
import { ReasoningCard, type Verdict } from "@/components/ReasoningCard";
import { callBackground } from "@/lib/messages";
import { withTimeout } from "@/lib/withTimeout";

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
  seasonType: string | null;
  week: number | null;
  onPlanDraft: () => void;
}

export function RosterPanelList({ players, season, seasonType, week, onPlanDraft }: RosterPanelListProps) {
  const closeCalls = players.filter((p) => p.isCloseCall);

  if (!season || !seasonType || !week) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>
          No live signals yet — check back once the season&apos;s underway.
        </p>
        <button
          onClick={onPlanDraft}
          style={{
            alignSelf: "flex-start",
            padding: "7px 12px",
            borderRadius: 6,
            border: "none",
            background: "var(--accent-o)",
            color: "var(--board)",
            font: "700 12px var(--font-body)",
            cursor: "pointer",
          }}
        >
          Plan your draft →
        </button>
      </div>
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
        <PlayerRow key={p.sleeperPlayerId} player={p} season={season} seasonType={seasonType} week={week} />
      ))}
    </ul>
  );
}

function PlayerRow({
  player,
  season,
  seasonType,
  week,
}: {
  player: PanelPlayer;
  season: string;
  seasonType: string;
  week: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [reasoning, setReasoning] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetched, setFetched] = useState(false);

  async function toggle() {
    if (!expanded && !fetched && player.sleeperPlayerId) {
      setLoading(true);
      try {
        const data = await withTimeout(
          callBackground<{ recommendation: { verdict: Verdict; reasoning_markdown: string } | null }>({
            type: "backend:recommendation",
            sleeperPlayerId: player.sleeperPlayerId,
            season,
            seasonType,
            week,
          }),
          10000,
          "Couldn't reach 4th & Long's servers."
        );
        setVerdict(data.recommendation?.verdict ?? null);
        setReasoning(data.recommendation?.reasoning_markdown ?? null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong.");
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
      {expanded && error && <p style={{ color: "var(--accent-x)", fontSize: 12, margin: "6px 0 0" }}>{error}</p>}
      {expanded && !error && <ReasoningCard verdict={verdict} reasoningMarkdown={reasoning} loading={loading} />}
    </li>
  );
}

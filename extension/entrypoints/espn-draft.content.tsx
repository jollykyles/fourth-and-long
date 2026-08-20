import { createShadowRootUi } from "#imports";
import ReactDOM from "react-dom/client";
import { useEffect, useState } from "react";
import { getTokensCss } from "@/lib/tokens.css";
import { callBackground } from "@/lib/messages";
import { useEspnUrlParam } from "@/lib/useEspnUrlParam";
import { FloatingPanel } from "@/components/FloatingPanel";
import type { DraftBoardEntry } from "@/lib/backendApi";

// UNCONFIRMED against a real live draft — see the plan's explicit callout.
// draftDetail.picks[] field names are confirmed from community-
// reverse-engineered library source (cwendt94/espn-api), not observed
// directly; the player-pool response shape below is a best guess at the
// same "Player" object shape the roster page uses. Both are written to
// degrade gracefully (fall back to showing the full board unfiltered)
// rather than break if the real shape differs — expect to adjust the
// field names here once tested against a real draft.
interface DraftPick {
  playerId?: number;
  teamId?: number;
  overallPickNumber?: number;
}
interface DraftDetailData {
  draftDetail?: { drafted?: boolean; inProgress?: boolean; picks?: DraftPick[] };
}
interface PoolPlayer {
  id?: number;
  fullName?: string;
  defaultPositionId?: number;
  proTeamId?: number;
}

const POSITION_MAP: Record<number, string> = { 1: "QB", 2: "RB", 3: "WR", 4: "TE", 5: "K", 16: "D/ST" };

function extractPoolPlayers(data: unknown): PoolPlayer[] {
  if (Array.isArray(data)) return data as PoolPlayer[];
  if (data && typeof data === "object") {
    const maybePlayers = (data as { players?: unknown }).players;
    if (Array.isArray(maybePlayers)) {
      // Some ESPN views wrap each entry as { player: {...} } like the
      // roster response does — try that shape too.
      return maybePlayers.map((p) => (p && typeof p === "object" && "player" in p ? (p as { player: PoolPlayer }).player : (p as PoolPlayer)));
    }
  }
  return [];
}

export function DraftAssistant() {
  const myTeamIdParam = useEspnUrlParam("teamId");
  const myTeamId = myTeamIdParam ? Number(myTeamIdParam) : null;
  const [board, setBoard] = useState<DraftBoardEntry[] | null>(null);
  const [draftedNames, setDraftedNames] = useState<Set<string>>(new Set());
  const [myTurn, setMyTurn] = useState<boolean | null>(null);
  const [poolSize, setPoolSize] = useState(0);

  useEffect(() => {
    callBackground<{ board: DraftBoardEntry[] }>({
      type: "backend:draftBoard",
      season: String(new Date().getFullYear()),
    })
      .then((data) => setBoard(data.board))
      .catch(() => setBoard([]));
  }, []);

  useEffect(() => {
    // Reset draft-pick tracking whenever the active team/league changes —
    // e.g. switching which draft you're viewing via in-app navigation,
    // without a page reload — instead of carrying over another draft's
    // stale picks/turn state.
    setDraftedNames(new Set());
    setMyTurn(null);
    setPoolSize(0);
    if (!myTeamId) return;

    const playerPoolById = new Map<number, PoolPlayer>();

    function onMessage(event: MessageEvent) {
      if (event.source !== window) return;
      if (event.data?.source !== "fourth-and-long") return;

      if (event.data.type === "espn-player-pool") {
        const players = extractPoolPlayers(event.data.data);
        for (const p of players) {
          if (p.id) playerPoolById.set(p.id, p);
        }
        setPoolSize(playerPoolById.size);
      }

      if (event.data.type === "espn-draft-detail") {
        const data: DraftDetailData = event.data.data;
        const picks = data.draftDetail?.picks ?? [];

        const names = new Set<string>();
        for (const pick of picks) {
          if (!pick.playerId) continue;
          const poolPlayer = playerPoolById.get(pick.playerId);
          if (poolPlayer?.fullName) names.add(poolPlayer.fullName);
        }
        setDraftedNames(names);

        const nextPick = picks.find((p) => !p.playerId);
        setMyTurn(nextPick ? nextPick.teamId === myTeamId : null);
      }

      // Reconnaissance — confirms for real whether ESPN's draft room pushes
      // live updates over a socket, and what they look like, so this can
      // be wired for real afterward instead of guessed at.
      if (event.data.type === "espn-ws-message") {
        console.log("[4th & Long] espn-ws-message", event.data.url, event.data.data);
      }
    }

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [myTeamId]);

  if (!myTeamId) return null; // not on a specific team's draft view — nothing to show

  if (board === null) {
    return (
      <FloatingPanel platform="espn" title="DRAFT BOARD">
        <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading draft board…</p>
      </FloatingPanel>
    );
  }

  // Best-effort filter — if name-matching against the intercepted picks
  // isn't resolving anything (player pool never arrived, or its shape
  // didn't match), fall back to the full board rather than show nothing.
  const available = draftedNames.size > 0 ? board.filter((p) => !draftedNames.has(p.name)) : board;

  return (
    <FloatingPanel platform="espn" title="DRAFT BOARD">
      {myTurn !== null && (
        <div
          style={{
            marginBottom: 10,
            padding: "6px 10px",
            borderRadius: 6,
            background: myTurn ? "var(--accent-o)" : "var(--board-raised)",
            color: myTurn ? "var(--board)" : "var(--chalk-dim)",
            font: "800 12px var(--font-display)",
            letterSpacing: "0.03em",
            textAlign: "center",
          }}
        >
          {myTurn ? "IT'S YOUR PICK" : "WAITING…"}
        </div>
      )}
      {poolSize === 0 && (
        <p style={{ color: "var(--chalk-dim)", fontSize: 11, margin: "0 0 8px" }}>
          Showing the full board — couldn&apos;t confirm who&apos;s drafted yet.
        </p>
      )}
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
        {available.slice(0, 8).map((p) => (
          <li key={p.sleeperPlayerId} style={{ fontSize: 12, color: "var(--chalk)" }}>
            <span style={{ color: "var(--accent-o)", fontWeight: 700 }}>#{p.rank}</span> {p.name}{" "}
            <span style={{ color: "var(--chalk-dim)" }}>
              {p.position} {p.team ? `· ${p.team}` : ""}
            </span>
            {p.reasoningMarkdown && (
              <p style={{ margin: "2px 0 0", color: "var(--chalk-dim)", fontSize: 11 }}>{p.reasoningMarkdown}</p>
            )}
          </li>
        ))}
      </ul>
    </FloatingPanel>
  );
}

// Confirmed against a real live draft. Mounts unconditionally — DraftAssistant
// reads teamId reactively via useEspnUrlParam so switching drafts in-app
// (no page reload) still works.
export default defineContentScript({
  matches: ["https://fantasy.espn.com/football/draft*"],
  cssInjectionMode: "ui",

  async main(ctx) {
    const ui = await createShadowRootUi(ctx, {
      name: "fourth-and-long-draft-panel",
      position: "overlay",
      alignment: "bottom-right",
      zIndex: 2147483647,
      css: getTokensCss(),
      onMount: (container) => {
        const root = ReactDOM.createRoot(container);
        root.render(<DraftAssistant />);
        return root;
      },
      onRemove: (root) => root?.unmount(),
    });

    ui.mount();
  },
});

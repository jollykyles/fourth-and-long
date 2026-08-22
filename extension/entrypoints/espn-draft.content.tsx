import { createShadowRootUi } from "#imports";
import ReactDOM from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { getTokensCss } from "@/lib/tokens.css";
import { callBackground } from "@/lib/messages";
import { useEspnUrlParam } from "@/lib/useEspnUrlParam";
import { FloatingPanel } from "@/components/FloatingPanel";
import type { DraftBoardEntry } from "@/lib/backendApi";

// Confirmed against a real completed FAAB draft (leagueId 1914832491, 64
// picks, 4 teams) — both the REST shape below and the live WebSocket
// protocol further down. draftDetail.picks[].playerId is -1 for an
// unfilled slot, NOT undefined/0/null — a real, confirmed sentinel, not a
// guess. Every field here (playerId, teamId, overallPickNumber,
// lineupSlotId) was checked against the real completed picks array, e.g.
// pick #4 was {teamId: 1, playerId: 3117251 (Christian McCaffrey),
// lineupSlotId: 2}.
interface DraftPick {
  playerId: number;
  teamId?: number;
  overallPickNumber?: number;
  lineupSlotId?: number;
}
interface DraftDetailData {
  draftDetail?: { drafted?: boolean; inProgress?: boolean; picks?: DraftPick[] };
}
// Confirmed against the real view=draftInit response (1027 players) — the
// {id, player: {...}} wrapping extractPoolPlayers already handled matched
// exactly, no changes needed there.
interface PoolPlayer {
  id?: number;
  fullName?: string;
  defaultPositionId?: number;
  proTeamId?: number;
}

// A slot with no pick yet — confirmed real sentinel, not a guess (see
// DraftPick's own comment).
const UNPICKED_SLOT = -1;

// ESPN's draft room pushes live pick/clock events over a plain-text
// WebSocket at wss://fantasydraft.espn.com/game-1/league-{id}/JOIN?... —
// confirmed against a real console capture of an entire live draft (263
// messages, 64 real picks). Not JSON: each message is a space-delimited
// command plus positional args. Only INIT carries a large base64 blob
// (presumably the full draft state on connect) that was never decoded —
// out of scope here since the existing REST poll (mDraftDetail/draftInit)
// already supplies full-state hydration on load/reconnect; this only needs
// to layer live INCREMENTAL updates on top of that, which the other
// commands cover completely on their own:
//   SELECTED <teamId> <playerId> <lineupSlotId> [<memberGuid>] — a pick
//     was just made. memberGuid only appears on your own team's pick.
//   SELECTING <teamId> <msBudget> — a new team is now on the clock, with
//     their full time budget (confirmed: always 90000 in this league).
//   CLOCK <unknown> <msRemaining> <teamId> — periodic countdown tick for
//     whoever SELECTING last named. The first field's meaning was never
//     pinned down (stayed constant across an entire team's turn in every
//     sample seen) and isn't needed for anything built here.
// AUTOSUGGEST/AUTODRAFT/JOINED/TOKEN/PONG/STATE were all observed too but
// aren't used: AUTOSUGGEST is ESPN's own pick engine, not this product's
// differentiated ranked board; the rest are session/connection plumbing.
interface WsSelected {
  cmd: "SELECTED";
  teamId: number;
  playerId: number;
  lineupSlotId: number;
}
interface WsSelecting {
  cmd: "SELECTING";
  teamId: number;
  msBudget: number;
}
interface WsClock {
  cmd: "CLOCK";
  msRemaining: number;
  teamId: number;
}

function parseDraftWsMessage(raw: string): WsSelected | WsSelecting | WsClock | null {
  const parts = raw.trim().split(/\s+/);
  const [cmd, ...args] = parts;
  if (cmd === "SELECTED" && args.length >= 3) {
    const teamId = Number(args[0]);
    const playerId = Number(args[1]);
    const lineupSlotId = Number(args[2]);
    if ([teamId, playerId, lineupSlotId].some(Number.isNaN)) return null;
    return { cmd: "SELECTED", teamId, playerId, lineupSlotId };
  }
  if (cmd === "SELECTING" && args.length >= 2) {
    const teamId = Number(args[0]);
    const msBudget = Number(args[1]);
    if ([teamId, msBudget].some(Number.isNaN)) return null;
    return { cmd: "SELECTING", teamId, msBudget };
  }
  // The rare 2-token "CLOCK <n>" variant (observed twice in one real
  // draft, meaning unconfirmed) is deliberately not matched here — only
  // the dominant 4-token shape carries a usable msRemaining/teamId pair.
  if (cmd === "CLOCK" && args.length >= 3) {
    const msRemaining = Number(args[1]);
    const teamId = Number(args[2]);
    if ([msRemaining, teamId].some(Number.isNaN)) return null;
    return { cmd: "CLOCK", msRemaining, teamId };
  }
  return null;
}

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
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
  const [draftedPlayerIds, setDraftedPlayerIds] = useState<Set<number>>(new Set());
  const [poolSize, setPoolSize] = useState(0);
  // Fallback source for "is it my turn" before any live WS signal has
  // arrived (e.g. the page just loaded, or WS reconnaissance never fires
  // for some reason) — derived from the REST picks array the same way the
  // old, pre-WS version of this file worked. Once a real SELECTING/CLOCK
  // message arrives, onClockTeamId below takes over as the live,
  // authoritative source instead.
  const [restMyTurn, setRestMyTurn] = useState<boolean | null>(null);
  const [onClockTeamId, setOnClockTeamId] = useState<number | null>(null);
  const [msRemaining, setMsRemaining] = useState<number | null>(null);
  const playerPoolByIdRef = useRef(new Map<number, PoolPlayer>());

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
    setDraftedPlayerIds(new Set());
    setRestMyTurn(null);
    setOnClockTeamId(null);
    setMsRemaining(null);
    setPoolSize(0);
    playerPoolByIdRef.current = new Map();
    if (!myTeamId) return;

    function onMessage(event: MessageEvent) {
      if (event.source !== window) return;
      if (event.data?.source !== "fourth-and-long") return;

      if (event.data.type === "espn-player-pool") {
        const players = extractPoolPlayers(event.data.data);
        for (const p of players) {
          if (p.id) playerPoolByIdRef.current.set(p.id, p);
        }
        setPoolSize(playerPoolByIdRef.current.size);
      }

      if (event.data.type === "espn-draft-detail") {
        const data: DraftDetailData = event.data.data;
        const picks = data.draftDetail?.picks ?? [];

        // Authoritative full-state resync — REPLACES the set rather than
        // merging, since this is a complete snapshot (mDraftDetail/
        // draftInit), not an incremental update. Any pick the live WS
        // stream already told us about should already be reflected here
        // too by the time the next poll lands.
        const pickedIds = new Set(
          picks.filter((p) => p.playerId !== UNPICKED_SLOT).map((p) => p.playerId)
        );
        setDraftedPlayerIds(pickedIds);

        const nextPick = picks.find((p) => p.playerId === UNPICKED_SLOT);
        setRestMyTurn(nextPick ? nextPick.teamId === myTeamId : null);
      }

      if (event.data.type === "espn-ws-message") {
        const url = typeof event.data.url === "string" ? event.data.url : "";
        if (!url.includes("fantasydraft.espn.com")) return; // ignore unrelated sockets on the page (e.g. BAM/vision analytics)
        const raw = typeof event.data.data === "string" ? event.data.data : "";
        const parsed = parseDraftWsMessage(raw);
        if (!parsed) return;

        if (parsed.cmd === "SELECTED") {
          setDraftedPlayerIds((prev) => (prev.has(parsed.playerId) ? prev : new Set(prev).add(parsed.playerId)));
          // We just picked — clear the live "on the clock" state immediately
          // rather than waiting for the next team's SELECTING message, so
          // the panel doesn't keep showing "YOUR PICK" for the few seconds
          // until it arrives.
          if (parsed.teamId === myTeamId) {
            setOnClockTeamId(null);
            setMsRemaining(null);
          }
        }

        if (parsed.cmd === "SELECTING") {
          setOnClockTeamId(parsed.teamId);
          setMsRemaining(parsed.msBudget);
        }

        if (parsed.cmd === "CLOCK") {
          setOnClockTeamId(parsed.teamId);
          setMsRemaining(parsed.msRemaining);
        }
      }
    }

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [myTeamId]);

  if (!myTeamId) return null; // not on a specific team's draft view — nothing to show

  // Live WS signal wins once one has arrived; REST-derived state is only
  // the pre-WS fallback (see restMyTurn's own comment).
  const myTurn = onClockTeamId !== null ? onClockTeamId === myTeamId : restMyTurn;
  const draftedNames = new Set<string>();
  for (const id of draftedPlayerIds) {
    const name = playerPoolByIdRef.current.get(id)?.fullName;
    if (name) draftedNames.add(name);
  }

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
          {msRemaining !== null && <span style={{ marginLeft: 6, fontWeight: 700 }}>{formatCountdown(msRemaining)}</span>}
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

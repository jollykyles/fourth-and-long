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
  // Confirmed present on the same real mDraftDetail/draftInit response —
  // used only for {id, name} to label the other-team picks in the recent-
  // picks feed below with a real team name instead of a bare number.
  teams?: Array<{ id?: number; name?: string }>;
  // Also already present in the same response (mSettings is part of the
  // same view bundle buildRosterPollUrl requests) — lineupSlotCounts is
  // keyed by lineupSlotId as a string, mirrors lib/espn/client.ts's own
  // EspnLeagueSettingsSummary on the web app side exactly. Used only to
  // know how many starting slots exist per position, for the roster-needs
  // tracking below — not fetched specially for this, it was already
  // arriving unused.
  settings?: { rosterSettings?: { lineupSlotCounts?: Record<string, number> } };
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

// lineupSlotId space — a different numbering from POSITION_MAP's
// defaultPositionId space despite overlapping numbers, mirrors
// lib/espn/client.ts's SINGLE_POSITION_LINEUP_SLOTS exactly (duplicated
// here rather than imported — this file already keeps its own small
// mirrored constants for the extension/web boundary, same as
// SyncedRosterPlan.tsx's identical IR_SLOT_ID). Only the single-position
// starting slots — FLEX (23) is deliberately excluded, same reasoning as
// everywhere else this split shows up: "how many FLEX-only spots are open"
// isn't a single position to track a need against.
const SINGLE_POSITION_LINEUP_SLOTS: Record<number, string> = { 0: "QB", 2: "RB", 4: "WR", 6: "TE", 16: "D/ST", 17: "K" };

// How many of each position this league's starting lineup requires —
// summed from lineupSlotCounts, keyed by the same position labels
// DraftBoardEntry.position already uses. Bench/IR/FLEX slots don't count
// toward any single position's requirement (see the const above).
function startingRequirementsByPosition(lineupSlotCounts: Record<string, number> | undefined): Record<string, number> {
  const requirements: Record<string, number> = {};
  for (const [slotIdStr, position] of Object.entries(SINGLE_POSITION_LINEUP_SLOTS)) {
    requirements[position] = lineupSlotCounts?.[slotIdStr] ?? 0;
  }
  return requirements;
}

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
  // The full pick schedule for the whole draft, not just picks made so
  // far — confirmed real: a fresh mDraftDetail/draftInit response always
  // includes every future slot too, each with a fixed teamId and
  // playerId===UNPICKED_SLOT until filled. Kept as the single source of
  // truth (rather than a separate "drafted ids" Set) specifically so
  // "how many picks until mine" can be computed directly from it, not
  // just "is it my turn right now."
  const [picks, setPicks] = useState<DraftPick[]>([]);
  const [teamNamesById, setTeamNamesById] = useState<Map<number, string>>(new Map());
  const [lineupSlotCounts, setLineupSlotCounts] = useState<Record<string, number> | undefined>(undefined);
  const [poolSize, setPoolSize] = useState(0);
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
    setPicks([]);
    setTeamNamesById(new Map());
    setLineupSlotCounts(undefined);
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
        // Authoritative full-state resync — REPLACES rather than merges,
        // since this is a complete snapshot. Anything the live WS stream
        // already told us about should already be reflected here too by
        // the time the next poll lands.
        setPicks(data.draftDetail?.picks ?? []);
        const names = new Map<number, string>();
        for (const t of data.teams ?? []) {
          if (t.id !== undefined && t.name) names.set(t.id, t.name);
        }
        if (names.size > 0) setTeamNamesById(names);
        if (data.settings?.rosterSettings?.lineupSlotCounts) {
          setLineupSlotCounts(data.settings.rosterSettings.lineupSlotCounts);
        }
      }

      if (event.data.type === "espn-ws-message") {
        const url = typeof event.data.url === "string" ? event.data.url : "";
        if (!url.includes("fantasydraft.espn.com")) return; // ignore unrelated sockets on the page (e.g. BAM/vision analytics)
        const raw = typeof event.data.data === "string" ? event.data.data : "";
        const parsed = parseDraftWsMessage(raw);
        if (!parsed) return;

        if (parsed.cmd === "SELECTED") {
          // Fill the earliest still-open slot for that team — snake drafts
          // always fill in overallPickNumber order, so this is unambiguous
          // even without the WS message naming a pick number directly.
          // Silently ignored if the schedule hasn't loaded yet (rare —
          // the REST poll that supplies it fires on page load, before a
          // real pick could happen); the next poll resyncs regardless.
          setPicks((prev) => {
            const idx = prev.findIndex((p) => p.playerId === UNPICKED_SLOT && p.teamId === parsed.teamId);
            if (idx === -1) return prev;
            const next = [...prev];
            next[idx] = { ...next[idx], playerId: parsed.playerId, lineupSlotId: parsed.lineupSlotId };
            return next;
          });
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

  const orderedPicks = [...picks].sort((a, b) => (a.overallPickNumber ?? 0) - (b.overallPickNumber ?? 0));
  const upcoming = orderedPicks.filter((p) => p.playerId === UNPICKED_SLOT);
  const picksUntilMyTurn = myTeamId !== null ? upcoming.findIndex((p) => p.teamId === myTeamId) : -1;
  // Live WS signal wins once one has arrived; the schedule-derived count
  // above is the pre-WS fallback (page just loaded, or a reconnaissance
  // gap) — same "prefer live, fall back to REST" pattern as before.
  const myTurn = onClockTeamId !== null ? onClockTeamId === myTeamId : picksUntilMyTurn === 0;

  const draftedNames = new Set<string>();
  for (const p of picks) {
    if (p.playerId === UNPICKED_SLOT) continue;
    const name = playerPoolByIdRef.current.get(p.playerId)?.fullName;
    if (name) draftedNames.add(name);
  }

  const recentPicks = orderedPicks
    .filter((p) => p.playerId !== UNPICKED_SLOT)
    .slice(-5)
    .reverse()
    .map((p) => ({
      pickNumber: p.overallPickNumber ?? null,
      playerName: playerPoolByIdRef.current.get(p.playerId)?.fullName ?? `Player #${p.playerId}`,
      teamName: p.teamId !== undefined ? (teamNamesById.get(p.teamId) ?? `Team ${p.teamId}`) : "—",
    }));

  // Own-roster composition, resolved the same way recentPicks resolves
  // names: playerId → pool entry → defaultPositionId → POSITION_MAP. Used
  // to know which starting slots are still unfilled, not to model bench
  // depth or roster value overall.
  const myRoster = orderedPicks
    .filter((p) => p.teamId === myTeamId && p.playerId !== UNPICKED_SLOT)
    .map((p) => {
      const pooled = playerPoolByIdRef.current.get(p.playerId);
      return {
        playerId: p.playerId,
        name: pooled?.fullName ?? `Player #${p.playerId}`,
        position: pooled?.defaultPositionId !== undefined ? (POSITION_MAP[pooled.defaultPositionId] ?? "?") : "?",
      };
    });
  const positionCounts: Record<string, number> = {};
  for (const rp of myRoster) {
    positionCounts[rp.position] = (positionCounts[rp.position] ?? 0) + 1;
  }
  const startingRequirements = startingRequirementsByPosition(lineupSlotCounts);
  const neededPositions = Object.entries(startingRequirements)
    .filter(([position, required]) => (positionCounts[position] ?? 0) < required)
    .map(([position]) => position);

  if (board === null) {
    return (
      <FloatingPanel platform="espn" title="DRAFT ASSISTANT">
        <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading draft board…</p>
      </FloatingPanel>
    );
  }

  // Best-effort filter — if name-matching against the intercepted picks
  // isn't resolving anything (player pool never arrived, or its shape
  // didn't match), fall back to the full board rather than show nothing.
  const available = draftedNames.size > 0 ? board.filter((p) => !draftedNames.has(p.name)) : board;
  // First-pass need-aware bias, not a full value-based-drafting optimizer:
  // once a starting slot at some position is still unfilled, recommend the
  // best-ranked available player at THAT position rather than pure best-
  // available overall — `available` is already rank-ordered, so this is
  // just "first match at a needed position, else fall back to best overall."
  const needyTopPick = neededPositions.length > 0 ? (available.find((p) => neededPositions.includes(p.position)) ?? null) : null;
  const topPick = needyTopPick ?? available[0] ?? null;
  const nextFew = available.filter((p) => p !== topPick).slice(0, 5);

  return (
    <FloatingPanel platform="espn" title="DRAFT ASSISTANT">
      <div
        style={{
          marginBottom: 10,
          padding: "8px 10px",
          borderRadius: 6,
          background: myTurn ? "var(--accent-o)" : "var(--board-raised)",
          color: myTurn ? "var(--board)" : "var(--chalk-dim)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ font: "800 12px var(--font-display)", letterSpacing: "0.03em" }}>
            {myTurn
              ? "YOU'RE UP!"
              : picksUntilMyTurn > 0
                ? `${picksUntilMyTurn} pick${picksUntilMyTurn === 1 ? "" : "s"} until you're up`
                : "WAITING…"}
          </span>
          {msRemaining !== null && <span style={{ fontWeight: 700, fontSize: 12 }}>{formatCountdown(msRemaining)}</span>}
        </div>
        {myTurn && topPick && (
          <div style={{ marginTop: 6 }}>
            <div style={{ font: "800 14px var(--font-display)" }}>
              Go get {topPick.name} — {topPick.position}
              {topPick.team ? ` · ${topPick.team}` : ""}
            </div>
            {topPick.reasoningMarkdown && (
              <p style={{ margin: "2px 0 0", fontSize: 11, opacity: 0.9 }}>{topPick.reasoningMarkdown}</p>
            )}
          </div>
        )}
        {!myTurn && onClockTeamId !== null && (
          <p style={{ margin: "4px 0 0", fontSize: 11 }}>
            {teamNamesById.get(onClockTeamId) ?? `Team ${onClockTeamId}`} is on the clock.
          </p>
        )}
      </div>

      {poolSize === 0 && (
        <p style={{ color: "var(--chalk-dim)", fontSize: 11, margin: "0 0 8px" }}>
          Showing the full board — couldn&apos;t confirm who&apos;s drafted yet.
        </p>
      )}

      {myRoster.length > 0 && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ color: "var(--chalk-dim)", fontSize: 10, letterSpacing: "0.04em", marginBottom: 4 }}>YOUR ROSTER</div>
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 2 }}>
            {myRoster.map((rp) => (
              <li key={rp.playerId} style={{ fontSize: 11, color: "var(--chalk)" }}>
                <span style={{ color: "var(--chalk-dim)" }}>{rp.position}</span> {rp.name}
              </li>
            ))}
          </ul>
          {neededPositions.length > 0 && (
            <p style={{ margin: "4px 0 0", fontSize: 11, color: "var(--accent-o)" }}>
              Still need: {neededPositions.join(", ")}
            </p>
          )}
        </div>
      )}

      {recentPicks.length > 0 && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ color: "var(--chalk-dim)", fontSize: 10, letterSpacing: "0.04em", marginBottom: 4 }}>RECENT PICKS</div>
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 2 }}>
            {recentPicks.map((p, i) => (
              <li key={i} style={{ fontSize: 11, color: "var(--chalk-dim)" }}>
                {p.pickNumber !== null ? `#${p.pickNumber} ` : ""}
                {p.teamName} → <span style={{ color: "var(--chalk)" }}>{p.playerName}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div style={{ color: "var(--chalk-dim)", fontSize: 10, letterSpacing: "0.04em", marginBottom: 4 }}>
        {myTurn ? "OTHER OPTIONS" : "TOP AVAILABLE"}
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
        {(myTurn ? nextFew : available.slice(0, 6)).map((p) => (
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

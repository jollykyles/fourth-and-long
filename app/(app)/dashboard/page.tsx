"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";

const CURRENT_SEASON = String(new Date().getFullYear());

// ESPN-only — null for Sleeper (no write path exists for it, believed
// permanent since Sleeper's public API is read-only for third parties).
interface RosterPlayer {
  playerId: string;
  sleeperPlayerId: string | null;
  espnPlayerId: number | null;
  lineupSlotId: number | null;
  name: string;
  position: string | null;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
  isCloseCall: boolean;
  verdictTrend: "up" | "down" | null;
  verdictTrendReason: string | null;
  onBye: boolean;
  gameLocked: boolean;
  matchup: PlayerMatchup | null;
}

interface PlayerMatchup {
  espnPlayerId: number;
  opponentAbbr: string | null;
  isHome: boolean;
  rating: { average: number; rank: number } | null;
}

interface EmptyStarterSlot {
  lineupSlotId: number;
  position: string;
}

interface EspnPendingTransaction {
  id: string;
  status: string;
  processDate: string | null;
  items: Array<{ espnPlayerId: number; type: string }>;
  bidAmount: number | null;
}

interface RosterResponse {
  players: RosterPlayer[];
  signalsSeason: string | null;
  signalsWeek: number | null;
  signalsSeasonType: string | null;
  scoringPeriodId: number | null;
  emptyStarterSlots: EmptyStarterSlot[];
  waiverRank: number | null;
  pendingTransactions: EspnPendingTransaction[];
  leagueSize: number | null;
  isFaabLeague: boolean;
  positionContention: Record<string, PositionContention>;
  // Epoch ms — null once the draft has actually happened, not just
  // whenever picks last changed (see lib/espn/client.ts's draftDate).
  draftDate: number | null;
}

// ESPN never exposes what any other team has actually queued on waivers
// (confirmed directly, every other team's pendingTransactions comes back
// completely absent from the same response — standard across fantasy
// platforms, not a gap in what this fetches). This is the honest
// substitute: every team's current roster IS visible in the same
// response, so "how many other teams also have zero players at this
// position" is a real, computable proxy for contention risk.
interface PositionContention {
  teamsWithGap: number;
  teamsWithGapAheadInPriority: number;
}

interface EspnFreeAgent {
  espnPlayerId: number;
  name: string;
  position: string;
  team: string | null;
  injuryStatus: string | null;
  percentOwned: number;
  // ESPN's own kona_player_info status — see lib/espn/freeAgents.ts's
  // identical field. Passed straight through on Add so the API route
  // knows which of two genuinely different ESPN transaction types to send.
  status: string;
}

// Same slot-id space as SINGLE_POSITION_LINEUP_SLOTS-equivalent above, plus
// FLEX (23) — ESPN's own filter (X-Fantasy-Filter's filterSlotIds) accepts
// it directly and returns exactly the RB/WR/TE-eligible pool. Mirrors
// extension/lib/espnParse.ts's identical constant.
const FREE_AGENT_POSITIONS: Array<{ slotId: number; label: string }> = [
  { slotId: 0, label: "QB" },
  { slotId: 2, label: "RB" },
  { slotId: 4, label: "WR" },
  { slotId: 6, label: "TE" },
  { slotId: 23, label: "FLEX" },
  { slotId: 16, label: "D/ST" },
  { slotId: 17, label: "K" },
];

// Bench(20)/IR(21) added on top of FREE_AGENT_POSITIONS's starter-only
// slots — lib/espn/client.ts's identical BENCH_SLOT_IDS/IR_SLOT_ID.
function lineupSlotLabel(slotId: number): string {
  if (slotId === 20) return "Bench";
  if (slotId === 21) return "IR";
  return FREE_AGENT_POSITIONS.find((p) => p.slotId === slotId)?.label ?? `slot ${slotId}`;
}

function formatProcessDate(iso: string | null): string {
  if (!iso) return "soon";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function formatDraftDate(epochMs: number): string {
  return new Date(epochMs).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// Matches GET /api/extension/draft-board's board[] entries — that route
// needs no changes, it already accepts a cookie session (see the
// implementation plan). Independently mirrored rather than imported from
// the extension package, matching this codebase's existing convention
// (POSITION_MAP, BENCH_SLOT_IDS, and name-matching are already duplicated
// the same way between extension/ and the main app).
interface DraftBoardEntry {
  sleeperPlayerId: string;
  name: string;
  team: string | null;
  position: string;
  rank: number;
  verdict: string;
}

// ESPN's lineup slot IDs: anything >= 20 is bench/IR, not a starting slot.
// Mirrors lib/espn/client.ts's identical (unexported) constant.
const BENCH_SLOT_IDS = new Set([20, 21]);

// Mirrors lib/autopilot/lineupDecisions.ts's identical constant — used only
// to decide when to show the free-agent fallback below (a starter who's
// OUT/IR with no engine swap decision, meaning bestBenchOption found
// nothing to compare against).
const OUT_INJURY_STATUSES = new Set(["OUT", "INJURY_RESERVE"]);

type LineupRequest =
  | { kind: "swap"; starterEspnPlayerId: number; benchEspnPlayerId: number }
  | { kind: "fill"; emptySlotLineupId: number; benchEspnPlayerId: number }
  | { kind: "moveToIR"; benchEspnPlayerId: number }
  | { kind: "espnRecommendation"; items: Array<{ espnPlayerId: number; fromLineupSlotId: number; toLineupSlotId: number }> };

interface BoardLookup {
  bySleeperId: Map<string, DraftBoardEntry>;
  byPosition: Map<string, DraftBoardEntry[]>;
}

interface Suggestion {
  name: string;
  rank: number;
  benchPlayer: RosterPlayer;
}

// Same-position-only, bench-sourced-only — mirrors extension/components/
// sidebar/SyncedRosterPlan.tsx's findSuggestion, deliberately narrowed for
// this phase: never a free-agent/"board" suggestion (no execute path
// exists for that here yet), and never a cross-position FLEX suggestion
// (ESPN's real FLEX/slot-legality rules aren't decoded here — same
// conservative scoping as the extension's version).
// ESPN's own confirmed values meaning "not playing this week" — mirrors
// lib/autopilot/lineupDecisions.ts's identical OUT_INJURY_STATUSES. Real
// gap found live, 2026-10-07: this suggestion is purely rank-based, with
// no hard-fact filter at all — a season-ending IR player's preseason
// draft rank doesn't change just because they can never play again, so
// without this a literally impossible swap (confirmed: Jaxson Dart, IR,
// out for the season) could show up as "on your bench" here even though
// the real decision engine (bestBenchOption) already correctly excludes
// that exact player from ever being proposed as a real swap.
const DISPLAY_OUT_STATUSES = new Set(["OUT", "INJURY_RESERVE"]);

function findSuggestion(position: string | null, currentSleeperPlayerId: string | null, lookup: BoardLookup, bench: RosterPlayer[]): Suggestion | null {
  if (!position) return null;
  const currentRank = currentSleeperPlayerId ? lookup.bySleeperId.get(currentSleeperPlayerId)?.rank : undefined;

  const benchOption = bench
    .filter((b) => b.position === position && b.sleeperPlayerId)
    .filter((b) => (b.injuryStatus === null || !DISPLAY_OUT_STATUSES.has(b.injuryStatus)) && !b.onBye && !b.gameLocked)
    .map((b) => ({ player: b, entry: lookup.bySleeperId.get(b.sleeperPlayerId!) }))
    .filter((b): b is { player: RosterPlayer; entry: DraftBoardEntry } => !!b.entry)
    .sort((a, b) => a.entry.rank - b.entry.rank)[0];

  if (benchOption && (currentRank === undefined || benchOption.entry.rank < currentRank)) {
    return { name: benchOption.player.name, rank: benchOption.entry.rank, benchPlayer: benchOption.player };
  }
  return null;
}

// A claim that succeeds in a rotating-priority (non-FAAB) league typically
// sends you to the back of the waiver order — standard ESPN
// "WAIVERS_TRADITIONAL" behavior, confirmed via acquisitionSettings, though
// the exact before/after rank transition itself hasn't been directly
// captured, so this is phrased as "typically" rather than asserted as
// verified fact. Mirrors extension/components/sidebar/FreeAgentBrowser.tsx's
// identical function exactly (same thresholds, same phrasing).
function priorityCaution(percentOwned: number, waiverRank: number | null, leagueSize: number | null, isFaabLeague: boolean): string | null {
  if (isFaabLeague || waiverRank === null || leagueSize === null) return null;
  const isTopPriority = waiverRank <= Math.ceil(leagueSize / 3);
  if (!isTopPriority || percentOwned >= 20) return null;
  return `You're waiver priority #${waiverRank} of ${leagueSize} — a successful claim typically sends you to the back of the order. This player's only owned in ${percentOwned.toFixed(0)}% of leagues, so make sure they're worth spending it on.`;
}

interface Recommendation {
  verdict: "start" | "sit" | "flex-toss-up" | "cannot-play";
  reasoning_markdown: string;
}

// Mirrors lib/espn/news.ts's PlayerNewsItem exactly — real ESPN
// news/wire content, not this project's own analysis.
interface PlayerNewsItem {
  espnPlayerId: number;
  type: string;
  headline: string;
  story: string | null;
  published: string;
}

interface LeagueSummary {
  id: string;
  platform: "sleeper" | "espn";
  league_name: string;
  season: string;
  autopilot_enabled: boolean;
  // Populated by lib/espn/syncLeagueSettings.ts, at most once every 24h —
  // null until the first roster load for this league has happened at all.
  waiver_type: "faab" | "priority" | null;
  acquisition_budget: number | null;
  ir_slot_enabled: boolean | null;
  flex_slot_enabled: boolean | null;
  settings_synced_at: string | null;
  // User-set — only meaningful when waiver_type is "faab" (see
  // lib/autopilot/faabBid.ts). Defaults to "conservative" at the DB level.
  faab_bid_aggressiveness: "conservative" | "aggressive";
  // Same sync cadence/nullability as the settings fields above — this
  // user's actual ESPN team (name/logo), not the league's name. Powers the
  // header team switcher (components/TeamSwitcher.tsx).
  team_name: string | null;
  team_logo_url: string | null;
}

interface AutopilotActivityEntry {
  id: string;
  action: string;
  resultStatus: "success" | "error";
  reason: string | null;
  decisionCount: number | null;
  errorMessage: string | null;
  createdAt: string;
}

// Mirrors lib/autopilot/waiverDecisions.ts's WaiverDecision exactly — this
// is that same free decision engine, just displayed instead of executed
// (see app/api/leagues/[id]/suggestions/route.ts).
interface WaiverSuggestion {
  addEspnPlayerId: number;
  addName: string;
  addStatus: string;
  dropEspnPlayerId: number;
  dropName: string;
  position: string;
  reason: string;
}

// The "moveToIR" case of lib/autopilot/lineupDecisions.ts's LineupDecision.
interface IRSuggestion {
  kind: "moveToIR";
  benchEspnPlayerId: number;
  benchName: string;
  reason: string;
}

// The "swap" case of lib/autopilot/lineupDecisions.ts's LineupDecision —
// Auto-Pilot's real, injury/verdict/bye/projection-aware suggestion for a
// specific starter. Supersedes findSuggestion below (static draft-rank
// comparison only, blind to injury status) as PlayerRow's primary
// suggestion source; findSuggestion stays only as a fallback for when the
// engine has no opinion at all.
interface EngineSwapDecision {
  kind: "swap";
  starterEspnPlayerId: number;
  starterName: string;
  starterLineupSlotId: number;
  benchEspnPlayerId: number;
  benchName: string;
  benchLineupSlotId: number;
  reason: string;
}

// Mirrors lib/autopilot/lineupDecisions.ts's LineupHold exactly — why
// Auto-Pilot's real decision engine left a given starter alone, not a
// suggestion (there's nothing to execute here). Keyed by espnPlayerId so
// PlayerRow can look up "why is this exact starter in" without needing to
// know which lineup slot it's rendering.
interface LineupHold {
  espnPlayerId: number;
  name: string;
  reason: string;
}

// Mirrors lib/autopilot/computeTeamDecisions.ts's NamedEspnRecommendation
// exactly — ESPN's own lineup-optimization opinion, not this project's.
interface EspnRecommendation {
  currentProjectedPoints: number;
  newProjectedPoints: number;
  currentWinPct: number;
  newWinPct: number;
  items: Array<{ espnPlayerId: number; name: string; fromLineupSlotId: number; toLineupSlotId: number }>;
}

function useLeagues() {
  const [leagues, setLeagues] = useState<LeagueSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/leagues", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setLeagues(data.leagues);
      })
      .catch(() => setError("Couldn't load your leagues."));
  }, []);

  return { leagues, setLeagues, error };
}

function useRoster(leagueId: string | null) {
  const [roster, setRoster] = useState<RosterResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  function load(id: string, resetFirst: boolean) {
    if (resetFirst) {
      setRoster(null);
      setError(null);
    }
    // no-store — this reflects live, rapidly-changing ESPN state (pending
    // waivers can appear/disappear within seconds of a write elsewhere on
    // this same page); a stale cached response here is exactly the "shows
    // wrong until a manual page refresh" bug class this is guarding against.
    fetch(`/api/leagues/${id}/roster`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setRoster(data);
      })
      .catch(() => setError("Couldn't load your roster."));
  }

  useEffect(() => {
    if (!leagueId) return;
    load(leagueId, true);
  }, [leagueId]);

  // Re-fetches without clearing current state first — used after a
  // successful, non-pending waiver add. Unlike a lineup swap (existing
  // player, known before/after slot ids — see applyLineupItems below), a
  // newly added free agent has no existing entry to update in place, and
  // its landing slot isn't reliably known from the transaction response
  // alone. A full re-fetch is simpler and just as correct as trying to
  // hand-construct the new roster entry locally.
  function refetch() {
    if (leagueId) load(leagueId, false);
  }

  // Optimistic post-write update, mirrors the extension's useEspnRoster.
  // applyLineupSwap. Unlike the extension (which reloads the actual ESPN
  // tab, since THAT UI has no idea our write happened), this dashboard is
  // the only UI showing this data — applying the transaction response's
  // own per-player toLineupSlotId locally is enough, no reload needed.
  function applyLineupItems(items: Array<{ playerId: number; toLineupSlotId: number }>) {
    setRoster((prev) => {
      if (!prev) return prev;
      const updateMap = new Map(items.map((i) => [i.playerId, i.toLineupSlotId]));
      return {
        ...prev,
        players: prev.players.map((p) => {
          const newSlotId = p.espnPlayerId !== null ? updateMap.get(p.espnPlayerId) : undefined;
          if (newSlotId === undefined) return p;
          return { ...p, lineupSlotId: newSlotId, isStarter: !BENCH_SLOT_IDS.has(newSlotId) };
        }),
        emptyStarterSlots: prev.emptyStarterSlots.filter(
          (slot) => !items.some((i) => i.toLineupSlotId === slot.lineupSlotId)
        ),
      };
    });
  }

  return { roster, error, applyLineupItems, refetch };
}

function useEntitled() {
  const [entitled, setEntitled] = useState<boolean | null>(null);
  useEffect(() => {
    fetch("/api/subscriptions/autopilot-status", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => setEntitled(!!data.entitled))
      .catch(() => setEntitled(false));
  }, []);
  return entitled;
}

function useAutopilotActivity(leagueId: string | null, enabled: boolean) {
  const [entries, setEntries] = useState<AutopilotActivityEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!leagueId || !enabled) {
      setEntries(null);
      return;
    }
    fetch(`/api/leagues/${leagueId}/autopilot-activity`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setEntries(data.entries);
      })
      .catch(() => setError("Couldn't load Auto-Pilot activity."));
  }, [leagueId, enabled]);

  return { entries, error };
}

// Mirrors app/api/leagues/[id]/stash-candidates/route.ts's StashCandidateItem.
interface StashCandidateItem {
  espnPlayerId: number;
  name: string;
  position: string;
  team: string | null;
  draftBoardRank: number | null;
  returnEstimate: string | null;
  reasoning: string;
}

function useStashCandidates(leagueId: string | null, enabled: boolean) {
  const [items, setItems] = useState<StashCandidateItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!leagueId || !enabled) {
      setItems(null);
      return;
    }
    fetch(`/api/leagues/${leagueId}/stash-candidates`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setItems(data.items);
      })
      .catch(() => setError("Couldn't load stash candidates."));
  }, [leagueId, enabled]);

  return { items, error };
}

// Mirrors lib/espn/activity.ts's LeagueActivityEntry (plus resolved
// names, added server-side in the route) exactly.
interface LeagueActivityEntry {
  topicId: string;
  date: string;
  type: string;
  messageTypeId: number;
  label: string | null;
  espnPlayerId: number | null;
  toTeamId: number | null;
  fromTeamId: number | null;
  isSystemGenerated: boolean;
  playerName: string | null;
  toTeamName: string | null;
  fromTeamName: string | null;
}

// League-wide, not just this user's team — every connected ESPN league,
// free (see the route's own comment: this reads ESPN's own
// already-public-to-the-league data, nothing this product decided or
// executed).
function useLeagueActivity(leagueId: string | null, enabled: boolean) {
  const [entries, setEntries] = useState<LeagueActivityEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!leagueId || !enabled) {
      setEntries(null);
      return;
    }
    fetch(`/api/leagues/${leagueId}/activity?days=14`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setEntries(data.entries);
      })
      .catch(() => setError("Couldn't load league activity."));
  }, [leagueId, enabled]);

  return { entries, error };
}

// A standing, per-league "never touch this player" preference — free for
// any connected league (see the route's own comment), not gated on
// entitled/canExecute the way real execute actions are: this is just a
// setting, not a transaction.
function useProtectedPlayers(leagueId: string | null) {
  const [protectedIds, setProtectedIds] = useState<Set<string> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!leagueId) {
      setProtectedIds(null);
      return;
    }
    fetch(`/api/leagues/${leagueId}/protected-players`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setProtectedIds(new Set<string>(data.sleeperPlayerIds));
      })
      .catch(() => setError("Couldn't load protected players."));
  }, [leagueId]);

  async function toggle(sleeperPlayerId: string) {
    if (!leagueId || !protectedIds) return;
    const isProtected = protectedIds.has(sleeperPlayerId);
    // Optimistic — this is a plain preference toggle, not a real ESPN
    // transaction, so there's no "pending/busy" phase worth showing.
    setProtectedIds((prev) => {
      const next = new Set(prev);
      if (isProtected) next.delete(sleeperPlayerId);
      else next.add(sleeperPlayerId);
      return next;
    });
    try {
      await fetch(`/api/leagues/${leagueId}/protected-players`, {
        method: isProtected ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sleeperPlayerId }),
      });
    } catch {
      // Revert on a real network failure — a silent, permanent drift
      // between what's shown and what's actually stored would be worse
      // than a rare visible flicker back.
      setProtectedIds((prev) => {
        const next = new Set(prev);
        if (isProtected) next.add(sleeperPlayerId);
        else next.delete(sleeperPlayerId);
        return next;
      });
    }
  }

  return { protectedIds, toggle, error };
}

interface PendingDecision {
  id: string;
  kind: string;
  summary: string;
  reason: string;
  executeAfter: string;
  createdAt: string;
}

// The review half of the decide/hold/review/execute window — today's
// still-`pending` rows the decide cron (app/api/cron/autopilot-decide)
// already queued for this league, not yet acted on by the execute cron
// (app/api/cron/autopilot-run) ~2h later. `enabled` mirrors
// useAutopilotActivity's own gate: only worth fetching for a league
// Auto-Pilot is actually enabled for.
function usePendingDecisions(leagueId: string | null, enabled: boolean) {
  const [decisions, setDecisions] = useState<PendingDecision[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!leagueId || !enabled) {
      setDecisions(null);
      return;
    }
    fetch(`/api/leagues/${leagueId}/pending-decisions`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setDecisions(data.decisions);
      })
      .catch(() => setError("Couldn't load Auto-Pilot's queued decisions."));
  }, [leagueId, enabled]);

  async function cancel(decisionId: string) {
    if (!leagueId) return;
    // Optimistic removal, same reasoning as useProtectedPlayers.toggle —
    // reverted below only on a genuine failure (network error or the
    // route's 409 for "already ran"), not held pending a round trip.
    const previous = decisions;
    setDecisions((prev) => (prev ?? []).filter((d) => d.id !== decisionId));
    try {
      const res = await fetch(`/api/leagues/${leagueId}/pending-decisions/${decisionId}/cancel`, { method: "POST" });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
    } catch (err) {
      setDecisions(previous);
      setError(err instanceof Error ? err.message : "Couldn't cancel that decision.");
    }
  }

  return { decisions, cancel, error };
}

// Free for every connected ESPN league (see the route's own doc comment)
// — `enabled` here is just canExecute (live ESPN season), never `entitled`.
// Execution itself still checks entitlement separately, same as every
// other write path on this page.
function useSuggestions(leagueId: string | null, enabled: boolean) {
  const [waiverSuggestions, setWaiverSuggestions] = useState<WaiverSuggestion[] | null>(null);
  const [irSuggestions, setIRSuggestions] = useState<IRSuggestion[] | null>(null);
  const [swapDecisions, setSwapDecisions] = useState<EngineSwapDecision[] | null>(null);
  const [espnRecommendation, setEspnRecommendation] = useState<EspnRecommendation | null | undefined>(undefined);
  const [lineupHolds, setLineupHolds] = useState<LineupHold[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!leagueId || !enabled) {
      setWaiverSuggestions(null);
      setIRSuggestions(null);
      setSwapDecisions(null);
      setEspnRecommendation(undefined);
      setLineupHolds(null);
      return;
    }
    fetch(`/api/leagues/${leagueId}/suggestions`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (data.error) {
          setError(data.error);
          return;
        }
        const decisions = data.lineupDecisions as Array<{ kind: string }>;
        setWaiverSuggestions(data.waiverDecisions);
        setIRSuggestions(decisions.filter((d): d is IRSuggestion => d.kind === "moveToIR"));
        setSwapDecisions(decisions.filter((d): d is EngineSwapDecision => d.kind === "swap"));
        setEspnRecommendation(data.espnRecommendation);
        setLineupHolds(data.lineupHolds ?? []);
      })
      .catch(() => setError("Couldn't load suggestions."));
  }, [leagueId, enabled]);

  return { waiverSuggestions, irSuggestions, swapDecisions, espnRecommendation, lineupHolds, error };
}

function useDraftBoard(enabled: boolean) {
  const [board, setBoard] = useState<DraftBoardEntry[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    fetch(`/api/extension/draft-board?season=${CURRENT_SEASON}`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => setBoard(data.board ?? []))
      .catch(() => setBoard([]));
  }, [enabled]);
  return board;
}

function DashboardContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const preferredLeagueId = searchParams.get("leagueId");

  const { leagues, setLeagues, error: leaguesError } = useLeagues();
  const [activeLeagueId, setActiveLeagueId] = useState<string | null>(null);

  useEffect(() => {
    if (!leagues || leagues.length === 0) return;
    const preferred = preferredLeagueId && leagues.find((l) => l.id === preferredLeagueId);
    setActiveLeagueId(preferred ? preferred.id : leagues[0].id);
  }, [leagues, preferredLeagueId]);

  const { roster, error: rosterError, applyLineupItems, refetch } = useRoster(activeLeagueId);
  const activeLeague = leagues?.find((l) => l.id === activeLeagueId) ?? null;
  const entitled = useEntitled();

  // Every-other-visit nudge toward actually buying Auto-Pilot — only for a
  // genuinely not-yet-subscribed visitor with an ESPN league connected
  // (something real to sell against); entitled === false specifically
  // (not null) so this never fires while the entitlement check is still
  // loading.
  const upsellModalCandidate = !!activeLeague && activeLeague.platform === "espn" && !activeLeague.autopilot_enabled && entitled === false;
  const upsellModalDue = useUpsellModalDue(upsellModalCandidate);
  const [upsellModalDismissed, setUpsellModalDismissed] = useState(false);

  const currentYear = new Date().getFullYear();
  const isPastSeason = activeLeague ? Number(activeLeague.season) !== currentYear : false;
  // Swap/fill only makes sense for a live ESPN season — a closed past
  // season can't accept a transaction, and Sleeper has no write path here
  // (its public API is read-only for third parties). Sleeper leagues and
  // past seasons render exactly as they always have, untouched.
  const canExecute = activeLeague?.platform === "espn" && !isPastSeason;
  const board = useDraftBoard(canExecute);
  const { entries: autopilotActivity, error: autopilotActivityError } = useAutopilotActivity(
    activeLeagueId,
    !!activeLeague?.autopilot_enabled
  );
  const {
    waiverSuggestions,
    irSuggestions,
    swapDecisions,
    espnRecommendation,
    lineupHolds,
    error: suggestionsError,
  } = useSuggestions(activeLeagueId, canExecute);
  const { entries: leagueActivity, error: leagueActivityError } = useLeagueActivity(activeLeagueId, canExecute);
  const { items: stashCandidates, error: stashCandidatesError } = useStashCandidates(activeLeagueId, canExecute);
  const { protectedIds, toggle: toggleProtect } = useProtectedPlayers(activeLeagueId);
  const {
    decisions: pendingDecisions,
    cancel: cancelPendingDecision,
    error: pendingDecisionsError,
  } = usePendingDecisions(activeLeagueId, !!activeLeague?.autopilot_enabled);

  // Tracks every espnPlayerId a transaction touches (both sides of a swap,
  // not just the one clicked) so every affected row's phase stays in sync
  // — mirrors the extension's SyncedRosterPlan.tsx exactly, same reasoning
  // (React batches the state update from applyLineupItems together with
  // this one, so a single tracked id would go unmatched the instant a
  // player's row moved to a different section's array).
  const [action, setAction] = useState<{ ids: number[]; phase: "busy" | "success" } | null>(null);
  const [swapError, setSwapError] = useState<string | null>(null);

  // Both belong to whichever league was active when they were set — nothing
  // else clears them, so switching leagues used to leave a stale error
  // banner (or a stale busy/success player highlight) describing a
  // completely unrelated team on screen.
  useEffect(() => {
    setSwapError(null);
    setAction(null);
  }, [activeLeagueId]);

  // Names for players not yet on the roster (a just-submitted add's target
  // isn't in roster.players until it actually lands) — populated only from
  // free agents this session has clicked Add on. A pending claim from
  // before this session, or made directly on ESPN, falls back to a numeric
  // label rather than a whole second free-agent-by-id lookup path — a real
  // gap kept small on purpose, mirrors SyncedRosterPlan.tsx's identical
  // choice.
  const [knownNames, setKnownNames] = useState<Map<number, string>>(new Map());
  const [freeAgentPositionSlotId, setFreeAgentPositionSlotId] = useState<number | null>(null);
  const [freeAgents, setFreeAgents] = useState<EspnFreeAgent[] | null>(null);
  const [freeAgentsError, setFreeAgentsError] = useState<string | null>(null);
  const freeAgentsRef = useRef<HTMLDivElement>(null);

  function phaseFor(espnPlayerId: number | null): "idle" | "busy" | "success" {
    if (espnPlayerId === null) return "idle";
    return action?.ids.includes(espnPlayerId) ? action.phase : "idle";
  }

  async function executeLineupMove(request: LineupRequest, involvedIds: number[]) {
    if (!entitled) {
      router.push("/extension/upgrade");
      return;
    }
    setSwapError(null);
    setAction({ ids: involvedIds, phase: "busy" });
    try {
      const res = await fetch(`/api/leagues/${activeLeagueId}/lineup`, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
      setAction({ ids: involvedIds, phase: "success" });
      applyLineupItems(data.items);
    } catch (err) {
      setSwapError(err instanceof Error ? err.message : "Something went wrong.");
      setAction(null);
    }
  }

  // Primitive params, not full EspnFreeAgent/RosterPlayer objects — shared
  // by the free-agent browser (which has those full objects in hand) and
  // WaiverSuggestionsSection (which only ever has the suggestion's own
  // add/drop ids/names/status, not a full free-agent search result for the
  // player it's suggesting).
  async function executeWaiverClaim(
    addEspnPlayerId: number,
    addName: string,
    addStatus: string,
    dropEspnPlayerId: number | null,
    dropName?: string,
    bidAmount?: number | null
  ) {
    if (!entitled) {
      router.push("/extension/upgrade");
      return;
    }
    setSwapError(null);
    setKnownNames((prev) => {
      const next = new Map(prev).set(addEspnPlayerId, addName);
      return dropName !== undefined && dropEspnPlayerId !== null ? next.set(dropEspnPlayerId, dropName) : next;
    });
    const involvedIds = [addEspnPlayerId, ...(dropEspnPlayerId !== null ? [dropEspnPlayerId] : [])];
    setAction({ ids: involvedIds, phase: "busy" });
    try {
      const res = await fetch(`/api/leagues/${activeLeagueId}/waiver-claim`, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ addEspnPlayerId, addStatus, dropEspnPlayerId, bidAmount: bidAmount ?? null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
      setAction({ ids: involvedIds, phase: "success" });
      // A PENDING result hasn't actually changed the roster yet (a queued
      // waiver claim, sometimes processed days later) — refetching would
      // just show the exact same team, easy to misread as "it didn't
      // work." Matches SyncedRosterPlan.tsx's identical handling.
      if (!data.isPending) refetch();
    } catch (err) {
      setSwapError(err instanceof Error ? err.message : "Something went wrong.");
      setAction(null);
    }
  }

  // Free agents used to only load once you clicked a position pill — the
  // whole section rendered as just a row of buttons and nothing else,
  // which read as "closed" rather than as a real part of the dashboard.
  // Defaulting to QB (the first entry in FREE_AGENT_POSITIONS) means
  // there's always something real to look at the moment the page loads,
  // same as every other section here. Re-fires on every league switch —
  // not just the first-ever load — so it's the correct default no matter
  // which team you're currently looking at.
  useEffect(() => {
    if (canExecute && activeLeagueId) selectFreeAgentPosition(FREE_AGENT_POSITIONS[0].slotId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLeagueId, canExecute]);

  // Owns the fetch itself (rather than FreeAgentsSection reacting to a
  // "preselected position" prop via its own effect) so both this
  // component's position-picker buttons AND the "zero players at this
  // position" callout's jump-to-free-agents action can trigger the exact
  // same click-driven fetch, with nothing watching a prop for changes.
  function selectFreeAgentPosition(slotId: number) {
    setFreeAgentPositionSlotId(slotId);
    setFreeAgents(null);
    setFreeAgentsError(null);
    if (!activeLeagueId) return;
    fetch(`/api/leagues/${activeLeagueId}/free-agents?position=${slotId}&scoringPeriodId=${roster?.scoringPeriodId ?? 0}`, {
      cache: "no-store",
    })
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setFreeAgentsError(data.error);
        else setFreeAgents(data.players);
      })
      .catch(() => setFreeAgentsError("Couldn't load free agents."));
  }

  async function executeCancelClaim(transactionId: string, involvedIds: number[]) {
    if (!entitled) {
      router.push("/extension/upgrade");
      return;
    }
    setSwapError(null);
    setAction({ ids: involvedIds, phase: "busy" });
    try {
      const res = await fetch(`/api/leagues/${activeLeagueId}/waiver-cancel`, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
      setAction({ ids: involvedIds, phase: "success" });
      refetch();
    } catch (err) {
      setSwapError(err instanceof Error ? err.message : "Something went wrong.");
      setAction(null);
    }
  }

  async function executeUpdateBid(transactionId: string, bidAmount: number, involvedIds: number[]) {
    if (!entitled) {
      router.push("/extension/upgrade");
      return;
    }
    setSwapError(null);
    setAction({ ids: involvedIds, phase: "busy" });
    try {
      const res = await fetch(`/api/leagues/${activeLeagueId}/waiver-update-bid`, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionId, bidAmount }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
      setAction({ ids: involvedIds, phase: "success" });
      refetch();
    } catch (err) {
      setSwapError(err instanceof Error ? err.message : "Something went wrong.");
      setAction(null);
    }
  }

  async function updateFaabAggressiveness(leagueId: string, aggressiveness: "conservative" | "aggressive") {
    // Optimistic — this is a low-stakes preference toggle, not a
    // transaction, so no busy/error UI machinery like the execute*
    // functions above.
    setLeagues((prev) => prev?.map((l) => (l.id === leagueId ? { ...l, faab_bid_aggressiveness: aggressiveness } : l)) ?? prev);
    try {
      const res = await fetch(`/api/leagues/${leagueId}`, {
        method: "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ faabBidAggressiveness: aggressiveness }),
      });
      if (!res.ok) throw new Error();
    } catch {
      setSwapError("Couldn't save that setting — try again.");
    }
  }

  function jumpToFreeAgents(positionLabel: string) {
    const slot = FREE_AGENT_POSITIONS.find((p) => p.label === positionLabel);
    if (slot) selectFreeAgentPosition(slot.slotId);
    freeAgentsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  if (leaguesError) {
    return <main className="mx-auto max-w-xl px-6 py-16 text-center text-accent-x">{leaguesError}</main>;
  }

  if (leagues && leagues.length === 0) {
    return (
      <main className="mx-auto max-w-xl px-6 py-16 text-center">
        <p className="text-chalk-dim">No league connected yet.</p>
        <Link href="/leagues/connect" className="mt-4 inline-block text-sm font-medium underline">
          Connect a league
        </Link>
      </main>
    );
  }

  const players = roster?.players ?? null;
  const starters = players?.filter((p) => p.isStarter) ?? [];
  const bench = players?.filter((p) => !p.isStarter) ?? [];
  const emptyStarterSlots = roster?.emptyStarterSlots ?? [];

  const lookup: BoardLookup = { bySleeperId: new Map(), byPosition: new Map() };
  if (board) {
    for (const e of board) {
      lookup.bySleeperId.set(e.sleeperPlayerId, e);
      const list = lookup.byPosition.get(e.position) ?? [];
      list.push(e);
      lookup.byPosition.set(e.position, list);
    }
  }

  function resolvePlayerName(espnPlayerId: number): string {
    return players?.find((p) => p.espnPlayerId === espnPlayerId)?.name ?? knownNames.get(espnPlayerId) ?? `Player #${espnPlayerId}`;
  }

  // Cross-referenced into FreeAgentsSection so a player already claimed
  // doesn't show a live "Add" button — ESPN's free-agent pool itself
  // doesn't remove a player just because a claim is pending against them
  // (onTeamId stays 0 until the claim actually processes).
  const pendingAddIds = new Set(
    (roster?.pendingTransactions ?? []).flatMap((t) => t.items.filter((i) => i.type === "ADD").map((i) => i.espnPlayerId))
  );

  // The literal gap that prompted this feature: an empty starter slot
  // where the bench ALSO has zero players of that position, meaning
  // there's genuinely nothing rostered that could fill it — distinct from
  // (and louder than) an empty slot that could already be filled from the
  // bench, which the ordinary Empty Slots row + suggestion/picker already
  // covers below.
  const zeroPositionGaps = canExecute ? emptyStarterSlots.filter((slot) => bench.every((p) => p.position !== slot.position)) : [];

  return (
    <div className="flex min-h-[calc(100vh-1px)] flex-col">
      {activeLeague && upsellModalCandidate && upsellModalDue && !upsellModalDismissed && (
        <AutopilotUpsellModal leagueName={activeLeague.league_name} onDismiss={() => setUpsellModalDismissed(true)} />
      )}
      {/* Not sticky — only the app-wide header in app/(app)/layout.tsx stays
          pinned. Stacking two sticky bars needs a guessed pixel offset for
          the second one's top, which breaks the moment either bar's height
          changes; this just scrolls away with the page instead, which is
          fine for a league switcher that isn't needed mid-scroll anyway. */}
      {/* Switching teams itself now lives in the app-wide header (see
          components/TeamSwitcher.tsx, next to "+ New team") — this is just
          a read-only label for whichever one that switcher currently has
          active, not a second control for the same job. */}
      {activeLeague && (
        <header className="flex items-center justify-end gap-2 border-b border-wire bg-board-deep/90 px-6 py-3">
          {roster?.draftDate && (
            <span className="rounded-full bg-accent/15 px-2.5 py-1.5 text-xs font-medium text-accent">
              Draft: {formatDraftDate(roster.draftDate)}
            </span>
          )}
          <span className="text-sm font-medium text-chalk">{activeLeague.team_name ?? activeLeague.league_name}</span>
          {activeLeague.team_name && <span className="text-sm text-chalk-dim">· {activeLeague.league_name}</span>}
          <span className="rounded-full bg-board-raised px-2.5 py-1.5 text-xs font-medium text-chalk-dim">
            {activeLeague.platform === "espn" ? "ESPN" : "Sleeper"}
          </span>
        </header>
      )}

      <div className="mx-auto grid w-full max-w-[1600px] flex-1 grid-cols-1 gap-6 px-6 py-6 lg:grid-cols-3">
        {/* LEFT SIDEBAR — this league's rules and what Auto-Pilot/the league
            itself have been up to. Secondary/informational context, kept
            out of the main column so it doesn't push the actual roster
            further down the page. */}
        <aside className="flex flex-col gap-6 lg:sticky lg:top-[73px] lg:order-1 lg:max-h-[calc(100vh-89px)] lg:self-start lg:overflow-y-auto lg:pb-4">
          <div>
            <h1 className="font-display text-xl font-extrabold tracking-wide text-chalk">
              {isPastSeason ? `Your ${activeLeague?.season} roster` : "Your roster this week"}
            </h1>
            {activeLeague && <p className="mt-0.5 text-sm text-chalk-dim">{activeLeague.league_name}</p>}
          </div>
          {activeLeague && <LeagueSettingsCard league={activeLeague} onChangeAggressiveness={updateFaabAggressiveness} />}
          {activeLeague?.autopilot_enabled && (
            <PendingDecisionsSection decisions={pendingDecisions} error={pendingDecisionsError} onCancel={cancelPendingDecision} />
          )}
          {activeLeague?.autopilot_enabled && (
            <AutopilotActivitySection entries={autopilotActivity} error={autopilotActivityError} />
          )}
          {/* Real gap found 2026-09-25: when a league's autopilot_enabled
              is false (never turned on, or a non-entitled account), the two
              sections above simply don't render — leaving NOTHING here at
              all, no matter why Auto-Pilot is off. That meant a
              not-yet-subscribed user had no discoverable path to actually
              buy Auto-Pilot from the dashboard (the only real entry point,
              /extension/upgrade, was otherwise reachable only via a
              locked-action button that itself requires autopilot_enabled
              to already be true, or the extension's own connect flow).
              Shown for ESPN leagues only — Auto-Pilot doesn't do anything
              for Sleeper yet (see /extension/upgrade's own note). */}
          {/* entitled !== null (not just truthy) — waiting for the real
              entitlement check to resolve before rendering anything here
              at all avoids a real bug found live: rendering immediately
              off !!entitled showed the not-entitled (blurred + Upgrade
              button) version first, since entitled starts as null while
              loading, then visibly collapsed to the plain one-liner the
              instant the real "yes, entitled" check landed a moment
              later. */}
          {activeLeague && !activeLeague.autopilot_enabled && activeLeague.platform === "espn" && entitled !== null && (
            <AutopilotUpsellCard
              entitled={entitled}
              leagueId={activeLeague.id}
              leagueName={activeLeague.league_name}
              onEnabled={() => setLeagues((prev) => prev?.map((l) => (l.id === activeLeague.id ? { ...l, autopilot_enabled: true } : l)) ?? prev)}
            />
          )}
          {canExecute && <LeagueActivitySection entries={leagueActivity} error={leagueActivityError} />}
        </aside>

        {/* MAIN — the actual roster and the moves you can make on it right
            now. Everything here is either your team as it stands or a
            direct action on it (swap/fill/cancel/bid), never read-only
            commentary — that lives in the sidebars instead. */}
        <main className="flex flex-col gap-6 lg:order-2">
          {rosterError && <p className="text-sm text-accent-x">{rosterError}</p>}
          {swapError && <p className="text-sm text-accent-x">{swapError}</p>}
          {!players && !rosterError && <p className="text-sm text-chalk-dim">Loading…</p>}

          {zeroPositionGaps.length > 0 && (
            <div className="flex flex-col gap-2 rounded-card border-2 border-accent-x/40 bg-accent-x-dim px-4 py-3">
              {zeroPositionGaps.map((slot, i) => {
                const contention = roster?.positionContention[slot.position];
                return (
                  <p key={i} className="text-sm font-medium text-accent-x">
                    ⚠ You have zero {slot.position}s on your roster — that empty starter slot can&apos;t be filled
                    from your bench.{" "}
                    {contention &&
                      (contention.teamsWithGap === 0
                        ? "No other team is short here either — likely an easy, uncontested pickup. "
                        : `${contention.teamsWithGap} other team${contention.teamsWithGap === 1 ? " is" : "s are"} also short at ${slot.position}. `)}
                    <button onClick={() => jumpToFreeAgents(slot.position)} className="underline">
                      Browse free agents →
                    </button>
                  </p>
                );
              })}
            </div>
          )}

          {players && (
            <>
              <RosterSection
                title="Starters"
                players={starters}
                season={roster?.signalsSeason ?? null}
                seasonType={roster?.signalsSeasonType ?? null}
                week={roster?.signalsWeek ?? null}
                bench={canExecute ? bench : undefined}
                lookup={canExecute ? lookup : undefined}
                phaseFor={canExecute ? phaseFor : undefined}
                locked={!entitled}
                onSwap={
                  canExecute
                    ? (starter, benchPlayer) =>
                        executeLineupMove(
                          { kind: "swap", starterEspnPlayerId: starter.espnPlayerId!, benchEspnPlayerId: benchPlayer.espnPlayerId! },
                          [starter.espnPlayerId!, benchPlayer.espnPlayerId!]
                        )
                    : undefined
                }
                holds={lineupHolds ?? undefined}
                swapDecisions={canExecute ? (swapDecisions ?? undefined) : undefined}
                onEngineSwap={
                  canExecute
                    ? (starterEspnPlayerId, benchEspnPlayerId) =>
                        executeLineupMove({ kind: "swap", starterEspnPlayerId, benchEspnPlayerId }, [starterEspnPlayerId, benchEspnPlayerId])
                    : undefined
                }
                waiverSuggestions={canExecute ? (waiverSuggestions ?? undefined) : undefined}
                onJumpToFreeAgents={jumpToFreeAgents}
                protectedIds={protectedIds ?? undefined}
                onToggleProtect={toggleProtect}
              />
              {canExecute && emptyStarterSlots.length > 0 && (
                <EmptySlotsSection
                  slots={emptyStarterSlots}
                  lookup={lookup}
                  bench={bench}
                  phaseFor={phaseFor}
                  locked={!entitled}
                  onFill={(slot, benchPlayer) =>
                    executeLineupMove(
                      { kind: "fill", emptySlotLineupId: slot.lineupSlotId, benchEspnPlayerId: benchPlayer.espnPlayerId! },
                      [benchPlayer.espnPlayerId!]
                    )
                  }
                />
              )}
              {(roster?.pendingTransactions.length ?? 0) > 0 && (
                <PendingMovesSection
                  pendingTransactions={roster?.pendingTransactions ?? []}
                  waiverRank={roster?.waiverRank ?? null}
                  isFaabLeague={roster?.isFaabLeague ?? false}
                  resolvePlayerName={resolvePlayerName}
                  phaseFor={phaseFor}
                  entitled={!!entitled}
                  onCancel={executeCancelClaim}
                  onUpdateBid={executeUpdateBid}
                />
              )}
              <RosterSection
                title="Bench"
                players={bench}
                season={roster?.signalsSeason ?? null}
                seasonType={roster?.signalsSeasonType ?? null}
                week={roster?.signalsWeek ?? null}
                protectedIds={protectedIds ?? undefined}
                onToggleProtect={toggleProtect}
              />

              {!roster?.signalsWeek && (
                <div className="rounded-card border border-dashed border-wire px-4 py-3 text-sm text-chalk-dim">
                  {isPastSeason
                    ? "Close-call reasoning is only tracked for the live season, not past years."
                    : "No live signals for the current week yet — check back once the season's underway."}
                </div>
              )}
            </>
          )}
        </main>

        {/* RIGHT SIDEBAR — everything Auto-Pilot/the free suggestions
            engine thinks you SHOULD do but hasn't done for you: ESPN's own
            recommendation, IR moves, waiver claims, and browsing free
            agents yourself. Grouped together as "actions on offer" next
            to (not buried beneath) the roster they'd change. */}
        {players && canExecute && (
          <aside className="flex flex-col gap-6 lg:sticky lg:top-[73px] lg:order-3 lg:max-h-[calc(100vh-89px)] lg:self-start lg:overflow-y-auto lg:pb-4">
            {espnRecommendation && (
              <EspnRecommendationSection
                recommendation={espnRecommendation}
                locked={!entitled}
                phaseFor={phaseFor}
                onExecute={() =>
                  executeLineupMove(
                    {
                      kind: "espnRecommendation",
                      items: espnRecommendation.items.map((i) => ({
                        espnPlayerId: i.espnPlayerId,
                        fromLineupSlotId: i.fromLineupSlotId,
                        toLineupSlotId: i.toLineupSlotId,
                      })),
                    },
                    espnRecommendation.items.map((i) => i.espnPlayerId)
                  )
                }
              />
            )}

            <IRSuggestionsSection
              suggestions={irSuggestions}
              error={suggestionsError}
              locked={!entitled}
              phaseFor={phaseFor}
              onMove={(s) => executeLineupMove({ kind: "moveToIR", benchEspnPlayerId: s.benchEspnPlayerId }, [s.benchEspnPlayerId])}
            />

            <WaiverSuggestionsSection
              suggestions={waiverSuggestions}
              error={suggestionsError}
              locked={!entitled}
              phaseFor={phaseFor}
              isFaabLeague={roster?.isFaabLeague ?? false}
              onAdd={(s, bidAmount) => executeWaiverClaim(s.addEspnPlayerId, s.addName, s.addStatus, s.dropEspnPlayerId, s.dropName, bidAmount)}
            />

            <StashCandidatesSection items={stashCandidates} error={stashCandidatesError} onReview={jumpToFreeAgents} />

            {activeLeagueId && (
              <div ref={freeAgentsRef}>
                <FreeAgentsSection
                  positionSlotId={freeAgentPositionSlotId}
                  players={freeAgents}
                  loadError={freeAgentsError}
                  onSelectPosition={selectFreeAgentPosition}
                  bench={bench}
                  lookup={lookup}
                  locked={!entitled}
                  phaseFor={phaseFor}
                  pendingAddIds={pendingAddIds}
                  waiverRank={roster?.waiverRank ?? null}
                  leagueSize={roster?.leagueSize ?? null}
                  isFaabLeague={roster?.isFaabLeague ?? true}
                  positionContention={roster?.positionContention ?? {}}
                  onAdd={(freeAgent, dropPlayer, bidAmount) =>
                    executeWaiverClaim(
                      freeAgent.espnPlayerId,
                      freeAgent.name,
                      freeAgent.status,
                      dropPlayer?.espnPlayerId ?? null,
                      dropPlayer?.name,
                      bidAmount
                    )
                  }
                />
              </div>
            )}
          </aside>
        )}
      </div>

      <footer className="mt-auto border-t border-wire px-6 py-5 text-center text-xs text-chalk-faint">
        4TH &amp; LONG — real ESPN data, real reasoning.
      </footer>
    </div>
  );
}

// Surfaces the Phase 0 league-settings snapshot (lib/espn/syncLeagueSettings.ts)
// so it's visible to a human, not just an internal decision input — the
// whole point being "you can see what this product actually knows about
// your league's rules," not a display of every column that exists. Renders
// nothing for a Sleeper league or before the first sync has happened (never
// shows a half-true guess in its place).
function LeagueSettingsCard({
  league,
  onChangeAggressiveness,
}: {
  league: LeagueSummary;
  onChangeAggressiveness: (leagueId: string, aggressiveness: "conservative" | "aggressive") => void;
}) {
  if (league.platform !== "espn" || !league.settings_synced_at) return null;
  return (
    <div className="flex flex-col gap-2 rounded-card border border-wire bg-board-raised px-3 py-2 text-xs text-chalk-dim">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-chalk">League rules:</span>
        <span className="rounded-full bg-board-raised px-2 py-0.5">
          {league.waiver_type === "faab"
            ? `FAAB waivers${league.acquisition_budget !== null ? ` · $${league.acquisition_budget} budget` : ""}`
            : "Rotating priority waivers"}
        </span>
        {league.ir_slot_enabled && <span className="rounded-full bg-board-raised px-2 py-0.5">IR slot</span>}
        {league.flex_slot_enabled && <span className="rounded-full bg-board-raised px-2 py-0.5">FLEX slot</span>}
        <span className="ml-auto text-chalk-dim">Synced {formatProcessDate(league.settings_synced_at)}</span>
      </div>
      {league.waiver_type === "faab" && (
        <div className="flex flex-wrap items-center gap-2 border-t border-wire pt-2">
          <span className="font-medium text-chalk">Auto-Pilot FAAB bidding:</span>
          <div className="flex gap-1">
            {(["conservative", "aggressive"] as const).map((option) => (
              <button
                key={option}
                onClick={() => onChangeAggressiveness(league.id, option)}
                className={`rounded-full px-2 py-0.5 capitalize ${
                  league.faab_bid_aggressiveness === option
                    ? "bg-accent text-board-deep"
                    : "bg-board-raised text-chalk-dim"
                }`}
              >
                {option}
              </button>
            ))}
          </div>
          <span className="w-full text-chalk-dim sm:w-auto">
            {league.faab_bid_aggressiveness === "aggressive"
              ? "Bids more (up to ~25% of what's left) to win more contested claims — spends your budget faster."
              : "Bids less (up to ~8% of what's left) — safer on budget, but more likely to lose a contested claim."}
          </span>
        </div>
      )}
    </div>
  );
}

function PendingMovesSection({
  pendingTransactions,
  waiverRank,
  isFaabLeague,
  resolvePlayerName,
  phaseFor,
  entitled,
  onCancel,
  onUpdateBid,
}: {
  pendingTransactions: EspnPendingTransaction[];
  waiverRank: number | null;
  isFaabLeague: boolean;
  resolvePlayerName: (espnPlayerId: number) => string;
  phaseFor: (espnPlayerId: number | null) => "idle" | "busy" | "success";
  entitled: boolean;
  onCancel: (transactionId: string, involvedIds: number[]) => void;
  onUpdateBid: (transactionId: string, bidAmount: number, involvedIds: number[]) => void;
}) {
  // Keyed by transaction id, not player id — a FAAB league can have
  // multiple pending claims involving overlapping players' names, but
  // never two pending edits for the same transaction at once.
  const [bidEdits, setBidEdits] = useState<Record<string, string>>({});

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-dim">
        Pending moves{waiverRank !== null ? ` · Waiver priority #${waiverRank}` : ""}
      </h2>
      <ul className="flex flex-col gap-2">
        {pendingTransactions.map((t) => {
          const involvedIds = t.items.map((item) => item.espnPlayerId);
          const phase = phaseFor(involvedIds[0] ?? null);
          const editValue = bidEdits[t.id];
          return (
            <li key={t.id} className="rounded-card border border-wire px-3 py-2 text-sm">
              {t.items.map((item, i) => (
                <div key={i}>
                  {item.type === "ADD" ? "+ Add " : "− Drop "}
                  {resolvePlayerName(item.espnPlayerId)}
                </div>
              ))}
              {isFaabLeague && t.bidAmount !== null && (
                <div className="mt-1 flex items-center gap-2">
                  <span className="text-xs text-chalk-dim">Bid: ${t.bidAmount}</span>
                  {editValue === undefined ? (
                    <button
                      onClick={() => setBidEdits((prev) => ({ ...prev, [t.id]: String(t.bidAmount) }))}
                      disabled={phase !== "idle"}
                      className="text-xs font-medium text-accent underline disabled:opacity-50"
                    >
                      {!entitled ? "🔒 Upgrade" : "Change bid"}
                    </button>
                  ) : (
                    <>
                      <input
                        type="number"
                        min={0}
                        value={editValue}
                        onChange={(e) => setBidEdits((prev) => ({ ...prev, [t.id]: e.target.value }))}
                        className="w-16 rounded border border-wire bg-transparent px-1.5 py-0.5 text-xs"
                      />
                      <button
                        onClick={() => {
                          const amount = Number(editValue);
                          if (Number.isFinite(amount) && amount >= 0) onUpdateBid(t.id, amount, involvedIds);
                          setBidEdits((prev) => {
                            const next = { ...prev };
                            delete next[t.id];
                            return next;
                          });
                        }}
                        disabled={phase !== "idle"}
                        className="text-xs font-medium text-accent underline disabled:opacity-50"
                      >
                        Save
                      </button>
                      <button
                        onClick={() =>
                          setBidEdits((prev) => {
                            const next = { ...prev };
                            delete next[t.id];
                            return next;
                          })
                        }
                        className="text-xs text-chalk-dim underline"
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>
              )}
              <div className="mt-1 flex items-center justify-between gap-2">
                <span className="text-xs text-chalk-dim">Processes {formatProcessDate(t.processDate)}</span>
                <button
                  onClick={() => onCancel(t.id, involvedIds)}
                  disabled={phase !== "idle"}
                  className="shrink-0 text-xs font-medium text-accent-x underline disabled:opacity-50"
                >
                  {!entitled ? "🔒 Upgrade" : phase === "busy" ? "Working…" : phase === "success" ? "✓ Done" : "Cancel"}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const AUTOPILOT_ACTION_LABELS: Record<string, string> = {
  autopilot_lineup_swap: "⇄ Lineup swap",
  autopilot_lineup_fill: "＋ Filled empty slot",
  autopilot_sweep: "✓ Checked lineup",
  autopilot_waiver_claim: "＋ Waiver claim submitted",
  // Still shown for a FAAB league when the remaining budget couldn't be
  // determined, or the league's acquisition limit was already hit — see
  // app/api/cron/autopilot-run/route.ts's FAAB branch.
  autopilot_waiver_advisory: "💡 Waiver suggestion (needs your review)",
};

// Phase 1/2 made this data real (audit_log rows under actor:"autopilot")
// but nothing surfaced it anywhere — this is that surface. Deliberately
// reads straight from the audit log rather than a separate "activity"
// concept: the log IS the activity, and duplicating it into a second
// representation would just be a second place for the two to drift apart.
// Matches vercel.json's real cron schedule exactly ("0 12 * * *" — once a
// day, noon UTC) — not a guess or an aspiration, the literal schedule this
// product runs the autopilot-run route on today. Rendered in the visitor's
// own local time via toLocaleString, so "8:00 AM" reads correctly whatever
// timezone they're actually in.
function nextAutopilotRunLabel(): string {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12, 0, 0));
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

// The actual review/hold window — see the "Protected players + a real
// decide/hold/review/execute window" plan. Only ever renders real rows
// from autopilot_pending_decisions, queued by the daily decide cron
// (app/api/cron/autopilot-decide) and not yet acted on by execute
// (app/api/cron/autopilot-run, ~2h later per DECIDE_HOLD_HOURS). Renders
// nothing at all once there's nothing pending (nothing queued yet today,
// or everything already ran) — this section is meant to disappear on a
// quiet day, not show an empty state every time someone glances at it.
function PendingDecisionsSection({
  decisions,
  error,
  onCancel,
}: {
  decisions: PendingDecision[] | null;
  error: string | null;
  onCancel: (decisionId: string) => void;
}) {
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  if (error) {
    return (
      <section className="flex flex-col gap-2 rounded-card-lg border border-accent/30 bg-accent-dim px-4 py-3.5">
        <h2 className="font-display text-xs font-extrabold tracking-widest text-accent">QUEUED FOR TODAY</h2>
        <p className="text-sm text-accent-x">{error}</p>
      </section>
    );
  }
  if (!decisions || decisions.length === 0) return null;

  async function handleCancel(decisionId: string) {
    setCancellingId(decisionId);
    try {
      onCancel(decisionId);
    } finally {
      setCancellingId(null);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-card-lg border border-accent/30 bg-accent-dim px-4 py-3.5">
      <h2 className="font-display text-xs font-extrabold tracking-widest text-accent">QUEUED FOR TODAY</h2>
      <p className="text-xs text-chalk-dim">
        Auto-Pilot decided these — they&apos;ll go through automatically unless you cancel one below.
      </p>
      <div className="flex flex-col gap-2">
        {decisions.map((decision) => (
          <div key={decision.id} className="flex flex-col gap-1 rounded-card border border-wire bg-board-raised px-3 py-2.5">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm font-medium text-chalk">{decision.summary}</span>
              <button
                onClick={() => handleCancel(decision.id)}
                disabled={cancellingId === decision.id}
                className="shrink-0 text-xs font-medium text-chalk-dim underline underline-offset-2 transition-colors hover:text-chalk disabled:opacity-50"
              >
                {cancellingId === decision.id ? "Cancelling…" : "Cancel"}
              </button>
            </div>
            <p className="text-xs text-chalk-dim">{decision.reason}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

// Fake, static rows styled exactly like AutopilotActivitySection's real
// entries (same labels as AUTOPILOT_ACTION_LABELS) — the point is to show
// the SHAPE of what Auto-Pilot would be doing, not real content, so this
// never claims a specific real decision that isn't actually being made.
// Blurred + non-interactive rather than omitted, so a not-yet-subscribed
// visitor sees what they're missing instead of an empty box.
const AUTOPILOT_UPSELL_PREVIEW_ROWS: Array<{ label: string; detail: string }> = [
  { label: "⇄ Lineup swap", detail: "Bench's replacement projected higher this week." },
  { label: "＋ Waiver claim submitted", detail: "Better-ranked free agent than your worst bench player." },
  { label: "✓ Checked lineup", detail: "No changes needed." },
];

// The one persistent, always-visible path to actually buying Auto-Pilot —
// see this card's own call site for the real gap this closes: previously
// NOTHING rendered here at all once a league's autopilot_enabled was
// false, for any reason (not yet subscribed, or a paying user just hasn't
// turned it on for this specific team), leaving no discoverable way in.
// Same disclosure copy as extension/(app)/extension/autopilot-connect's
// DISCLOSURE_ITEMS — deliberately kept in sync (this is the web-native
// version of that same consent moment, not a lighter/different one).
const AUTOPILOT_ENABLE_DISCLOSURE =
  "This turns Auto-Pilot ON for this team — 4th & Long will manage its lineup and waivers automatically. You can turn it back off any time.";

function AutopilotUpsellCard({
  entitled,
  leagueId,
  leagueName,
  onEnabled,
}: {
  entitled: boolean;
  leagueId: string;
  leagueName: string;
  onEnabled: () => void;
}) {
  const router = useRouter();
  const [enabling, setEnabling] = useState(false);
  const [enableError, setEnableError] = useState<string | null>(null);

  async function handleEnable() {
    setEnabling(true);
    setEnableError(null);
    try {
      const res = await fetch(`/api/leagues/${leagueId}/autopilot-enable`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't enable Auto-Pilot.");
      onEnabled();
    } catch (err) {
      setEnableError(err instanceof Error ? err.message : "Couldn't enable Auto-Pilot.");
      setEnabling(false);
    }
  }

  return (
    <section className="relative flex flex-col gap-3 rounded-card-lg border border-accent/40 bg-accent-dim px-4 py-3.5 shadow-[0_0_0_1px_rgba(0,0,0,0.02)]">
      <div className="flex items-center gap-2">
        <span className="relative flex h-2.5 w-2.5 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-75" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-accent" />
        </span>
        <h2 className="font-display text-xs font-extrabold tracking-widest text-accent">AUTO-PILOT COULD BE DOING THIS</h2>
      </div>

      <ul aria-hidden className="pointer-events-none flex select-none flex-col gap-2 blur-[3px]">
        {AUTOPILOT_UPSELL_PREVIEW_ROWS.map((row) => (
          <li key={row.label} className="text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="text-chalk">{row.label}</span>
              <span className="shrink-0 text-xs text-chalk-dim">Today</span>
            </div>
            <p className="mt-0.5 text-xs text-chalk-dim">{row.detail}</p>
          </li>
        ))}
      </ul>

      <div className="flex flex-col gap-2 border-t border-accent/20 pt-3">
        <p className="text-xs text-chalk-dim">
          {entitled ? AUTOPILOT_ENABLE_DISCLOSURE : `Turn on lineup + waiver automation for ${leagueName} — every move logged with the real reasoning behind it.`}
        </p>
        {enableError && <p className="text-xs text-accent-x">{enableError}</p>}
        {entitled ? (
          <button
            onClick={handleEnable}
            disabled={enabling}
            className="flex w-fit items-center justify-center gap-2 rounded-card bg-accent px-4 py-2 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50"
          >
            {enabling ? "Enabling…" : `I understand — enable Auto-Pilot for ${leagueName}`}
          </button>
        ) : (
          <button
            onClick={() => router.push(`/extension/upgrade?leagueName=${encodeURIComponent(leagueName)}`)}
            className="flex w-fit items-center justify-center gap-2 rounded-card bg-accent px-4 py-2 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98]"
          >
            🔒 Upgrade to Auto-Pilot
          </button>
        )}
      </div>
    </section>
  );
}

// "Every other visit" — a plain localStorage counter, not a precise
// analytics concept. Wrapped in try/catch since localStorage can throw
// (private browsing, blocked site data) — the failure mode there is just
// "never show the modal," never a broken dashboard.
function useUpsellModalDue(shouldConsider: boolean): boolean {
  const [due, setDue] = useState(false);
  useEffect(() => {
    if (!shouldConsider) return;
    try {
      const key = "fal_dashboard_visit_count";
      const count = (Number(window.localStorage.getItem(key)) || 0) + 1;
      window.localStorage.setItem(key, String(count));
      if (count % 2 === 0) setDue(true);
    } catch {
      // Never shown this visit — acceptable, see comment above.
    }
  }, [shouldConsider]);
  return due;
}

function AutopilotUpsellModal({ leagueName, onDismiss }: { leagueName: string; onDismiss: () => void }) {
  const router = useRouter();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-board-deep/70 px-6" onClick={onDismiss}>
      <div
        className="relative w-full max-w-md rounded-card-lg border border-accent/40 bg-board-raised p-6 shadow-[var(--shadow-raised)]"
        onClick={(e) => e.stopPropagation()}
      >
        <button onClick={onDismiss} className="absolute right-4 top-4 text-sm text-chalk-dim hover:text-chalk" aria-label="Dismiss">
          ✕
        </button>
        <h2 className="font-display text-lg font-extrabold tracking-wide text-chalk">AUTO-PILOT COULD BE DOING THIS</h2>
        <p className="mt-1 text-sm text-chalk-dim">for {leagueName}</p>

        <ul aria-hidden className="pointer-events-none mt-4 flex select-none flex-col gap-2 blur-[3px]">
          {AUTOPILOT_UPSELL_PREVIEW_ROWS.map((row) => (
            <li key={row.label} className="text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-chalk">{row.label}</span>
                <span className="shrink-0 text-xs text-chalk-dim">Today</span>
              </div>
              <p className="mt-0.5 text-xs text-chalk-dim">{row.detail}</p>
            </li>
          ))}
        </ul>

        <button
          onClick={() => router.push(`/extension/upgrade?leagueName=${encodeURIComponent(leagueName)}`)}
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-card bg-accent px-4 py-2.5 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98]"
        >
          🔒 Upgrade to Auto-Pilot
        </button>
      </div>
    </div>
  );
}

function AutopilotActivitySection({
  entries,
  error,
}: {
  entries: AutopilotActivityEntry[] | null;
  error: string | null;
}) {
  const lastRun = entries?.[0] ?? null;
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);

  async function openBillingPortal() {
    setPortalError(null);
    setPortalLoading(true);
    try {
      const res = await fetch("/api/billing/portal", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Couldn't open billing portal.");
      window.location.href = data.url;
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : "Couldn't open billing portal.");
      setPortalLoading(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-card-lg border border-accent/30 bg-accent-dim px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-accent" />
          </span>
          <h2 className="font-display text-xs font-extrabold tracking-widest text-accent">AUTO-PILOT ACTIVE</h2>
        </div>
        <button
          onClick={openBillingPortal}
          disabled={portalLoading}
          className="shrink-0 text-xs font-medium text-chalk-dim underline underline-offset-2 transition-colors hover:text-chalk disabled:opacity-50"
        >
          {portalLoading ? "Opening…" : "Manage billing"}
        </button>
      </div>
      {portalError && <p className="text-xs text-accent-x">{portalError}</p>}
      <div className="flex flex-col gap-1 border-b border-accent/20 pb-3 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-chalk-dim">Last check-in</span>
          <span className="text-chalk">{lastRun ? formatProcessDate(lastRun.createdAt) : "Not yet"}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-chalk-dim">Next check-in</span>
          <span className="text-chalk">{nextAutopilotRunLabel()}</span>
        </div>
      </div>
      {error && <p className="text-sm text-accent-x">{error}</p>}
      {!entries && !error && <p className="text-sm text-chalk-dim">Loading…</p>}
      {entries && entries.length === 0 && (
        <p className="text-sm text-chalk-dim">
          Hasn&apos;t run for this league yet — check back after the next scheduled sweep.
        </p>
      )}
      {entries && entries.length > 0 && (
        <ul className="flex max-h-80 flex-col gap-2 overflow-y-auto pr-1">
          {entries.map((entry) => (
            <li key={entry.id} className="text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className={entry.resultStatus === "error" ? "text-accent-x" : "text-chalk"}>
                  {AUTOPILOT_ACTION_LABELS[entry.action] ?? entry.action}
                </span>
                <span className="shrink-0 text-xs text-chalk-dim">{formatProcessDate(entry.createdAt)}</span>
              </div>
              {entry.reason && <p className="mt-0.5 text-xs text-chalk-dim">{entry.reason}</p>}
              {entry.resultStatus === "error" && entry.errorMessage && (
                <p className="mt-0.5 text-xs text-accent-x">{entry.errorMessage}</p>
              )}
              {entry.resultStatus === "success" && entry.action === "autopilot_sweep" && !entry.reason && (
                <p className="mt-0.5 text-xs text-chalk-dim">No changes needed.</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ESPN's own topic-type enum (lib/espn/activity.ts's buildActivityFilter
// names these exact strings in the request itself, so this is translating
// a confirmed, already-fetched field — not guessing at the unconfirmed
// numeric messageTypeId the way a made-up label for "type 119" would be).
// Used only as the fallback when the specific messageTypeId isn't one of
// the three actually confirmed (add/drop/waiver processed) — a real
// category beats a bare number, but it's still honestly less specific
// than those three.
const TOPIC_TYPE_LABELS: Record<string, string> = {
  ACTIVITY_TRANSACTIONS: "Transaction",
  ACTIVITY_SETTINGS: "League settings change",
  ACTIVITY_STATUS: "Status update",
  ACTIVITY_SCHEDULE: "Schedule change",
  MSG_BOARD: "Message board post",
  NOTE: "Note",
  POLL: "Poll",
};

function activityLine(entry: LeagueActivityEntry): string {
  if (entry.label === "add") return `＋ ${entry.playerName} added${entry.toTeamName ? ` — ${entry.toTeamName}` : ""}`;
  if (entry.label === "drop") return `− ${entry.playerName} dropped${entry.toTeamName ? ` — ${entry.toTeamName}` : ""}`;
  if (entry.label === "waiver processed") {
    // fromTeamId 0 is ESPN's "no team" sentinel (the free-agent pool), not
    // a real team — confirmed the same convention transaction responses
    // elsewhere already use, so it's left out of the line rather than
    // shown as a nonsense "Team #0".
    return `↻ ${entry.playerName} claimed off waivers${entry.toTeamName ? ` — ${entry.toTeamName}` : ""}`;
  }
  return TOPIC_TYPE_LABELS[entry.type] ?? entry.type;
}

// League-wide — every team's adds/drops/processed waiver claims, not just
// this user's own (AutopilotActivitySection above is this user's own
// audit_log). Reads ESPN's own "Recent Activity" feed directly — see
// lib/espn/activity.ts's own comment on exactly which message types are
// labeled with confidence vs shown as a generic, honestly-unlabeled
// fallback line rather than a guessed one.
function LeagueActivitySection({ entries, error }: { entries: LeagueActivityEntry[] | null; error: string | null }) {
  if (error) return null;
  return (
    <section className="flex flex-col gap-2 rounded-card border border-wire bg-board-raised px-4 py-3">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-dim">League activity</h2>
      {!entries && <p className="text-sm text-chalk-dim">Loading…</p>}
      {entries && entries.length === 0 && <p className="text-sm text-chalk-dim">Nothing in the last 14 days.</p>}
      {entries && entries.length > 0 && (
        <ul className="flex max-h-[34rem] flex-col gap-1.5 overflow-y-auto pr-1">
          {entries.map((entry, i) => (
            <li key={`${entry.topicId}-${i}`} className="flex items-center justify-between gap-2 text-sm">
              <span className={entry.label ? "text-chalk" : "text-chalk-dim"}>
                {activityLine(entry)}
              </span>
              <span className="shrink-0 text-xs text-chalk-dim">{formatProcessDate(entry.date)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ESPN's OWN lineup opinion (lib/espn/recommendations.ts), not this
// project's — shown separately from the regular lineup-swap suggestions
// rather than merged into them, since it's a genuinely different source
// with its own confidence (a real win-probability delta, not this
// project's own heuristic). Free to see, same execute-locks-not-visibility
// split as every other suggestion here. Not auto-executed by the cron —
// see computeTeamDecisions.ts's own comment on why that's deliberate.
function EspnRecommendationSection({
  recommendation,
  locked,
  phaseFor,
  onExecute,
}: {
  recommendation: EspnRecommendation;
  locked: boolean;
  phaseFor: (espnPlayerId: number | null) => "idle" | "busy" | "success";
  onExecute: () => void;
}) {
  const phase = phaseFor(recommendation.items[0]?.espnPlayerId ?? null);
  const pointsDelta = recommendation.newProjectedPoints - recommendation.currentProjectedPoints;
  return (
    <section className="flex flex-col gap-2 rounded-card border border-accent-good/30 bg-accent-good-dim px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-accent-good">ESPN recommends</h2>
        <button
          onClick={onExecute}
          disabled={phase !== "idle"}
          className="shrink-0 rounded-full bg-accent-good px-2.5 py-1 text-xs font-medium text-board-deep disabled:opacity-50"
        >
          {locked ? "🔒 Upgrade" : phase === "busy" ? "Applying…" : phase === "success" ? "✓ Applied" : "Apply"}
        </button>
      </div>
      <p className="text-xs text-accent-good">
        +{pointsDelta.toFixed(1)} projected pts, win probability {(recommendation.currentWinPct * 100).toFixed(0)}% →{" "}
        {(recommendation.newWinPct * 100).toFixed(0)}%
      </p>
      <ul className="flex flex-col gap-0.5">
        {recommendation.items.map((item) => (
          <li key={item.espnPlayerId} className="text-sm text-chalk">
            {item.name}: {lineupSlotLabel(item.fromLineupSlotId)} → {lineupSlotLabel(item.toLineupSlotId)}
          </li>
        ))}
      </ul>
    </section>
  );
}

// Free for every connected ESPN league (see useWaiverSuggestions/the
// route's own comment) — the "you should pick this guy up and drop this
// guy" callout, same free-to-see/paid-to-auto-execute split lineup swap
// suggestions already have via SuggestionRow. locked only changes what the
// button does, never whether the suggestion itself is visible.
// Free for every connected ESPN league, same split as WaiverSuggestionsSection
// below — the execute button locks, the suggestion itself never does.
function IRSuggestionsSection({
  suggestions,
  error,
  locked,
  phaseFor,
  onMove,
}: {
  suggestions: IRSuggestion[] | null;
  error: string | null;
  locked: boolean;
  phaseFor: (espnPlayerId: number | null) => "idle" | "busy" | "success";
  onMove: (suggestion: IRSuggestion) => void;
}) {
  if (error || (suggestions && suggestions.length === 0)) return null;
  return (
    <section className="flex flex-col gap-2 rounded-card border border-accent/30 bg-accent-dim px-4 py-3 /30">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-accent">IR suggestions</h2>
      {!suggestions && <p className="text-sm text-chalk-dim">Checking for injured bench players…</p>}
      {suggestions && suggestions.length > 0 && (
        <ul className="flex flex-col gap-2">
          {suggestions.map((s) => {
            const phase = phaseFor(s.benchEspnPlayerId);
            return (
              <li key={s.benchEspnPlayerId} className="flex items-center justify-between gap-2 text-sm">
                <div className="min-w-0">
                  <p className="text-chalk">
                    Move <span className="font-medium">{s.benchName}</span> to IR
                  </p>
                  <p className="text-xs text-chalk-dim">{s.reason}</p>
                </div>
                <button
                  onClick={() => onMove(s)}
                  disabled={phase !== "idle"}
                  className="shrink-0 rounded-full bg-accent px-2.5 py-1 text-xs font-medium text-board-deep disabled:opacity-50"
                >
                  {locked ? "🔒 Upgrade" : phase === "busy" ? "Moving…" : phase === "success" ? "✓ Moved" : "Move to IR"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function WaiverSuggestionsSection({
  suggestions,
  error,
  locked,
  phaseFor,
  isFaabLeague,
  onAdd,
}: {
  suggestions: WaiverSuggestion[] | null;
  error: string | null;
  locked: boolean;
  phaseFor: (espnPlayerId: number | null) => "idle" | "busy" | "success";
  isFaabLeague: boolean;
  onAdd: (suggestion: WaiverSuggestion, bidAmount?: number) => void;
}) {
  // Keyed by the free agent's id — this suggestions engine (lib/autopilot/
  // waiverDecisions.ts) only ever proposes one claim per position per
  // sweep, so there's no risk of two suggestions colliding on one key.
  const [bidAmounts, setBidAmounts] = useState<Record<number, string>>({});
  if (error || (suggestions && suggestions.length === 0)) return null;
  return (
    <section className="flex flex-col gap-2 rounded-card border border-accent-good/30 bg-accent-good-dim px-4 py-3">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-accent-good">
        Waiver suggestions
      </h2>
      {!suggestions && <p className="text-sm text-chalk-dim">Checking the waiver wire…</p>}
      {suggestions && suggestions.length > 0 && (
        <ul className="flex flex-col gap-2">
          {suggestions.map((s) => {
            const phase = phaseFor(s.addEspnPlayerId);
            const bidValue = bidAmounts[s.addEspnPlayerId] ?? "";
            return (
              <li key={s.addEspnPlayerId} className="flex items-center justify-between gap-2 text-sm">
                <div className="min-w-0">
                  <p className="text-chalk">
                    ＋ Add <span className="font-medium">{s.addName}</span>, drop{" "}
                    <span className="font-medium">{s.dropName}</span>
                  </p>
                  <p className="text-xs text-chalk-dim">{s.reason}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {isFaabLeague && (
                    <input
                      type="number"
                      min={0}
                      placeholder="$"
                      value={bidValue}
                      onChange={(e) => setBidAmounts((prev) => ({ ...prev, [s.addEspnPlayerId]: e.target.value }))}
                      className="w-12 rounded border border-wire bg-transparent px-1.5 py-1 text-xs"
                    />
                  )}
                  <button
                    onClick={() => onAdd(s, isFaabLeague ? Number(bidValue) || undefined : undefined)}
                    disabled={phase !== "idle"}
                    className="rounded-full bg-accent-good px-2.5 py-1 text-xs font-medium text-board-deep disabled:opacity-50"
                  >
                    {locked ? "🔒 Upgrade" : phase === "busy" ? "Adding…" : phase === "success" ? "✓ Added" : "Add"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// Free agents who are currently hurt but genuinely worth grabbing before
// they're healthy — a real, different question from WaiverSuggestionsSection
// above (which only ever proposes someone usable THIS week). Deliberately
// never offers a direct "Add" here the way that section does: picking who
// to drop for a player you can't start yet is exactly the kind of
// judgment call worth making deliberately in the free-agent browser
// itself, not a button away from a note about who's injured. "Review"
// jumps there instead, same navigation the roster's own "no one at this
// position" callouts already use.
function StashCandidatesSection({
  items,
  error,
  onReview,
}: {
  items: StashCandidateItem[] | null;
  error: string | null;
  onReview: (positionLabel: string) => void;
}) {
  if (error || (items && items.length === 0)) return null;
  return (
    <section className="flex flex-col gap-2 rounded-card border border-accent/30 bg-accent-dim px-4 py-3">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-accent">💎 Worth stashing</h2>
      {!items && <p className="text-sm text-chalk-dim">Checking injured free agents…</p>}
      {items && items.length > 0 && (
        <ul className="flex flex-col gap-2">
          {items.map((s) => (
            <li key={s.espnPlayerId} className="flex items-center justify-between gap-2 text-sm">
              <div className="min-w-0">
                <p className="text-chalk">
                  <span className="font-medium">{s.name}</span>{" "}
                  <span className="text-xs text-chalk-dim">
                    {s.position}
                    {s.team ? ` · ${s.team}` : ""}
                    {s.draftBoardRank ? ` · #${s.draftBoardRank} at position (preseason)` : ""}
                  </span>
                </p>
                <p className="text-xs text-chalk-dim">
                  {s.returnEstimate ? `${s.returnEstimate} — ` : ""}
                  {s.reasoning}
                </p>
              </div>
              <button
                onClick={() => onReview(s.position)}
                className="shrink-0 rounded-full bg-accent px-2.5 py-1 text-xs font-medium text-board-deep"
              >
                Review
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RosterSection({
  title,
  players,
  season,
  seasonType,
  week,
  bench,
  lookup,
  phaseFor,
  locked,
  onSwap,
  holds,
  swapDecisions,
  onEngineSwap,
  waiverSuggestions,
  onJumpToFreeAgents,
  protectedIds,
  onToggleProtect,
}: {
  title: string;
  players: RosterPlayer[];
  season: string | null;
  seasonType: string | null;
  week: number | null;
  // Only passed for the Starters section — swapping/picking attaches to
  // the STARTER's row (same convention as the extension's
  // SyncedRosterPlan.tsx); bench rows never get this, there's nothing to
  // swap them into if they're already the one being picked.
  bench?: RosterPlayer[];
  lookup?: BoardLookup;
  phaseFor?: (espnPlayerId: number | null) => "idle" | "busy" | "success";
  locked?: boolean;
  onSwap?: (starter: RosterPlayer, benchPlayer: RosterPlayer) => void;
  // Same starters-only scoping as bench/lookup/onSwap above — a hold
  // explains why Auto-Pilot left a STARTER alone, there's no equivalent
  // concept for a bench player.
  holds?: LineupHold[];
  // Same starters-only scoping — Auto-Pilot's real decision engine's
  // opinion per starter, preferred over the local findSuggestion below.
  swapDecisions?: EngineSwapDecision[];
  onEngineSwap?: (starterEspnPlayerId: number, benchEspnPlayerId: number) => void;
  waiverSuggestions?: WaiverSuggestion[];
  onJumpToFreeAgents?: (positionLabel: string) => void;
  // A standing "never touch this player" preference — passed to BOTH
  // Starters and Bench sections, unlike bench/lookup/onSwap above, since
  // protecting applies equally to either side of a swap.
  protectedIds?: Set<string>;
  onToggleProtect?: (sleeperPlayerId: string) => void;
}) {
  if (players.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-dim">{title}</h2>
      <ul className="flex flex-col divide-y divide-wire">
        {players.map((p) => (
          <PlayerRow
            key={p.playerId}
            player={p}
            season={season}
            seasonType={seasonType}
            week={week}
            bench={bench}
            lookup={lookup}
            phaseFor={phaseFor}
            locked={!!locked}
            onSwap={onSwap}
            holdReason={holds?.find((h) => h.espnPlayerId === p.espnPlayerId)?.reason}
            engineSwap={swapDecisions?.find((d) => d.starterEspnPlayerId === p.espnPlayerId)}
            onEngineSwap={onEngineSwap}
            freeAgentFallback={p.position ? waiverSuggestions?.find((w) => w.position === p.position) : undefined}
            onJumpToFreeAgents={onJumpToFreeAgents}
            isProtected={!!(p.sleeperPlayerId && protectedIds?.has(p.sleeperPlayerId))}
            onToggleProtect={onToggleProtect}
          />
        ))}
      </ul>
    </section>
  );
}

// Ranks candidates by draft-board position when known (unranked ones
// sorted after) — reused for two different pickers: a same-position
// starter/empty-slot swap (candidates pre-filtered to one position by the
// caller) and a free-agent drop-who picker (candidates deliberately NOT
// position-filtered — you might drop a different position than you're
// adding, matching the extension's FreeAgentBrowser exactly). Filtering
// happens at each call site rather than in here so this stays one shared,
// dumb "given this list, render a toggle+picker" component.
function rankedCandidates(players: RosterPlayer[], lookup: BoardLookup): Array<{ player: RosterPlayer; rank: number | null }> {
  return players
    .map((p) => ({ player: p, rank: p.sleeperPlayerId ? (lookup.bySleeperId.get(p.sleeperPlayerId)?.rank ?? null) : null }))
    .sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
}

// Always available when at least one candidate exists, unlike the single
// AI-suggested SuggestionRow, which only appears when the (deliberately
// small, ~50-player) draft board happens to rank someone as a clear
// upgrade. Real teams have plenty of bench players the board has no
// opinion on at all; without this, "no AI suggestion" silently meant "no
// way to change your lineup here," which isn't what a real management
// dashboard should do.
function BenchPickerToggle({
  label,
  candidates,
  phaseFor,
  locked,
  onPick,
}: {
  label: string;
  candidates: Array<{ player: RosterPlayer; rank: number | null }>;
  phaseFor: (espnPlayerId: number | null) => "idle" | "busy" | "success";
  locked: boolean;
  onPick: (player: RosterPlayer) => void;
}) {
  const [open, setOpen] = useState(false);
  if (candidates.length === 0) return null;

  return (
    <div className="mt-1">
      <button onClick={() => setOpen((o) => !o)} className="text-xs text-chalk-dim underline">
        {open ? "Cancel" : `${label} (${candidates.length} available)`}
      </button>
      {open && (
        <ul className="mt-1 flex flex-col gap-1">
          {candidates.map(({ player, rank }) => {
            const phase = phaseFor(player.espnPlayerId);
            return (
              <li key={player.playerId}>
                {/* Always attached, even when locked — the redirect-to-
                    upgrade lives inside executeLineupMove itself, re-checked
                    at click time rather than trusted from a stale `locked`
                    prop (same reasoning as the extension's equivalent
                    buttons). */}
                <button
                  onClick={() => {
                    onPick(player);
                    setOpen(false);
                  }}
                  disabled={phase !== "idle"}
                  className="w-full rounded-card border border-wire px-2 py-1 text-left text-xs hover:border-wire-strong disabled:opacity-50"
                >
                  {locked ? "🔒 " : phase === "busy" ? "…" : phase === "success" ? "✓ " : ""}
                  {player.name}
                  {rank !== null ? ` (#${rank})` : ""}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// A starter slot ESPN's own league settings say should be filled but has no
// player in it (roster.emptyStarterSlots — see lib/espn/client.ts). ESPN
// has no roster entry to observe for this; ManualDraftPlan-equivalent logic
// doesn't apply post-draft, so this renders as its own small section rather
// than folding into RosterSection, which is built around real players.
function EmptySlotsSection({
  slots,
  lookup,
  bench,
  phaseFor,
  locked,
  onFill,
}: {
  slots: EmptyStarterSlot[];
  lookup: BoardLookup;
  bench: RosterPlayer[];
  phaseFor: (espnPlayerId: number | null) => "idle" | "busy" | "success";
  locked: boolean;
  onFill: (slot: EmptyStarterSlot, benchPlayer: RosterPlayer) => void;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-dim">Empty starter slots</h2>
      <ul className="flex flex-col divide-y divide-wire">
        {slots.map((slot, i) => {
          const suggestion = findSuggestion(slot.position, null, lookup, bench);
          const phase = suggestion ? phaseFor(suggestion.benchPlayer.espnPlayerId) : "idle";
          return (
            <li key={`${slot.lineupSlotId}-${i}`} className="flex flex-col py-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="italic text-chalk-dim">
                  Empty <span className="not-italic">· {slot.position}</span>
                </span>
              </div>
              {suggestion && (
                <SuggestionRow
                  suggestion={suggestion}
                  phase={phase}
                  locked={locked}
                  verb="Add"
                  onExecute={() => onFill(slot, suggestion.benchPlayer)}
                />
              )}
              <BenchPickerToggle
                label="Change"
                candidates={rankedCandidates(bench.filter((b) => b.position === slot.position), lookup)}
                phaseFor={phaseFor}
                locked={locked}
                onPick={(benchPlayer) => onFill(slot, benchPlayer)}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function SuggestionRow({
  suggestion,
  phase,
  locked,
  verb,
  onExecute,
}: {
  suggestion: Suggestion;
  phase: "idle" | "busy" | "success";
  locked: boolean;
  verb: "Swap" | "Add";
  onExecute: () => void;
}) {
  return (
    <div className="mt-2 flex items-center justify-between gap-2 border-t border-dashed border-wire pt-2">
      <p className="text-xs text-accent">
        ▲ On your bench: {suggestion.name} (#{suggestion.rank})
      </p>
      <button
        onClick={onExecute}
        disabled={phase !== "idle"}
        className="shrink-0 rounded-full bg-accent px-2.5 py-1 text-xs font-medium text-board-deep disabled:opacity-50"
      >
        {locked ? "🔒 Upgrade" : phase === "busy" ? `${verb === "Swap" ? "Swapping" : "Adding"}…` : phase === "success" ? "✓ Done" : verb}
      </button>
    </div>
  );
}

// Browse-by-position free-agent/waiver pool — mirrors extension/components/
// sidebar/FreeAgentBrowser.tsx's data/logic, adapted to this file's Tailwind
// styling instead of the extension's inline styles. One deliberate
// departure from the extension's UI: there, Add always requires picking a
// bench player to drop first, even when the roster has open room. Here,
// Add executes directly (no drop) by default — the extension's forced-drop
// step doesn't fit this feature's own motivating case (an empty starter
// slot with nobody at that position at all, meaning there's nothing to
// drop). "Drop someone to make room" is a secondary, optional picker below
// it for when the roster actually is full — ESPN's own endpoint is the
// backstop if a driveless add is attempted without room, the same way it
// already backstops illegal cross-position lineup slots.
// Fully controlled — no internal fetch state of its own. The fetch itself
// (selectFreeAgentPosition) lives in DashboardContent, because it also
// needs to be triggered from the "zero players at this position" callout
// above (jumpToFreeAgents), not just from a click inside this section.
// Keeping the state in one place avoids the alternative of this component
// reacting to a "preselected position" prop via its own effect, which
// would just be routing the same click through an extra render.
function FreeAgentsSection({
  positionSlotId,
  players,
  loadError,
  onSelectPosition,
  bench,
  lookup,
  locked,
  phaseFor,
  pendingAddIds,
  waiverRank,
  leagueSize,
  isFaabLeague,
  positionContention,
  onAdd,
}: {
  positionSlotId: number | null;
  players: EspnFreeAgent[] | null;
  loadError: string | null;
  onSelectPosition: (slotId: number) => void;
  bench: RosterPlayer[];
  lookup: BoardLookup;
  locked: boolean;
  phaseFor: (espnPlayerId: number | null) => "idle" | "busy" | "success";
  pendingAddIds: Set<number>;
  waiverRank: number | null;
  leagueSize: number | null;
  isFaabLeague: boolean;
  positionContention: Record<string, PositionContention>;
  onAdd: (freeAgent: EspnFreeAgent, dropPlayer: RosterPlayer | null, bidAmount?: number) => void;
}) {
  const selectedLabel = FREE_AGENT_POSITIONS.find((p) => p.slotId === positionSlotId)?.label ?? null;
  const contention = selectedLabel ? positionContention[selectedLabel] : undefined;
  // Keyed by free agent id — same reasoning as WaiverSuggestionsSection's
  // identical state.
  const [bidAmounts, setBidAmounts] = useState<Record<number, string>>({});

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-chalk-dim">Free agents</h2>
      <div className="flex flex-wrap gap-1">
        {FREE_AGENT_POSITIONS.map((p) => (
          <button
            key={p.slotId}
            onClick={() => onSelectPosition(p.slotId)}
            className={`rounded-card px-2 py-1 text-xs font-medium ${
              positionSlotId === p.slotId
                ? "bg-accent text-board-deep"
                : "bg-board-raised text-chalk-dim"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {contention && (
        <p className={`text-xs ${contention.teamsWithGap > 0 ? "text-accent" : "text-chalk-dim"}`}>
          {contention.teamsWithGap === 0
            ? `📊 No other team is short at ${selectedLabel} — you're likely uncontested here.`
            : `📊 ${contention.teamsWithGap} other team${contention.teamsWithGap === 1 ? " is" : "s are"} also short at ${selectedLabel}${
                contention.teamsWithGapAheadInPriority > 0
                  ? `, including ${contention.teamsWithGapAheadInPriority} with better waiver priority than you — expect competition on the obvious top pick.`
                  : ", but none outrank your waiver priority."
              }`}
        </p>
      )}
      {loadError && <p className="text-sm text-accent-x">{loadError}</p>}
      {positionSlotId !== null && !loadError && players === null && <p className="text-sm text-chalk-dim">Loading…</p>}

      {players && (
        <ul className="flex flex-col gap-2">
          {players.length === 0 && <p className="text-sm text-chalk-dim">Nobody available at this position.</p>}
          {players.slice(0, 15).map((p) => {
            const phase = phaseFor(p.espnPlayerId);
            const isPending = pendingAddIds.has(p.espnPlayerId);
            const caution = !isPending ? priorityCaution(p.percentOwned, waiverRank, leagueSize, isFaabLeague) : null;
            const bidValue = bidAmounts[p.espnPlayerId] ?? "";
            const bidAmount = isFaabLeague ? Number(bidValue) || undefined : undefined;
            return (
              <li key={p.espnPlayerId} className="rounded-card border border-wire px-3 py-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium">{p.name}</div>
                    <div className="text-xs text-chalk-dim">
                      {p.position} {p.team ? `· ${p.team}` : ""} · {p.percentOwned.toFixed(0)}% owned
                      {p.injuryStatus && (
                        <span className="ml-1 rounded-full bg-accent-dim px-1.5 py-0.5 text-[10px] font-medium text-accent">
                          {p.injuryStatus}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {isFaabLeague && !isPending && (
                      <input
                        type="number"
                        min={0}
                        placeholder="$"
                        value={bidValue}
                        onChange={(e) => setBidAmounts((prev) => ({ ...prev, [p.espnPlayerId]: e.target.value }))}
                        className="w-12 rounded border border-wire bg-transparent px-1.5 py-1 text-xs"
                      />
                    )}
                    <button
                      onClick={() => onAdd(p, null, bidAmount)}
                      disabled={phase !== "idle" || isPending}
                      className="rounded-full bg-accent px-2.5 py-1 text-xs font-medium text-board-deep disabled:opacity-50"
                    >
                      {isPending ? "⏳ Pending" : locked ? "🔒 Upgrade" : phase === "busy" ? "Adding…" : phase === "success" ? "✓ Added" : "Add"}
                    </button>
                  </div>
                </div>
                {caution && <p className="mt-1 text-xs text-accent">⚠ {caution}</p>}
                {!isPending && (
                  <BenchPickerToggle
                    label="Drop someone to make room"
                    candidates={rankedCandidates(bench, lookup)}
                    phaseFor={phaseFor}
                    locked={locked}
                    onPick={(dropPlayer) => onAdd(p, dropPlayer, bidAmount)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function PlayerRow({
  player,
  season,
  seasonType,
  week,
  bench,
  lookup,
  phaseFor,
  locked,
  onSwap,
  holdReason,
  engineSwap,
  onEngineSwap,
  freeAgentFallback,
  onJumpToFreeAgents,
  isProtected,
  onToggleProtect,
}: {
  player: RosterPlayer;
  season: string | null;
  seasonType: string | null;
  week: number | null;
  bench?: RosterPlayer[];
  lookup?: BoardLookup;
  phaseFor?: (espnPlayerId: number | null) => "idle" | "busy" | "success";
  locked?: boolean;
  onSwap?: (starter: RosterPlayer, benchPlayer: RosterPlayer) => void;
  // Why Auto-Pilot's real decision engine left this exact starter alone —
  // see lib/autopilot/lineupDecisions.ts's LineupHold. Undefined for a
  // bench player (holds are starters-only) or when Auto-Pilot's
  // suggestions haven't loaded/aren't available for this league yet.
  holdReason?: string;
  // Auto-Pilot's real decision engine's own opinion for this exact
  // starter, when it has one — takes priority over the local
  // findSuggestion-derived `suggestion` below.
  engineSwap?: EngineSwapDecision;
  onEngineSwap?: (starterEspnPlayerId: number, benchEspnPlayerId: number) => void;
  // A same-position free-agent suggestion, shown only when this starter
  // needs help (OUT/IR/bye) and the engine found no valid bench
  // replacement to swap in instead.
  freeAgentFallback?: WaiverSuggestion;
  onJumpToFreeAgents?: (positionLabel: string) => void;
  isProtected?: boolean;
  onToggleProtect?: (sleeperPlayerId: string) => void;
}) {
  const suggestion = bench && lookup ? findSuggestion(player.position, player.sleeperPlayerId, lookup, bench) : null;
  const phase = phaseFor?.(player.espnPlayerId) ?? "idle";
  const needsHelp = (player.injuryStatus !== null && OUT_INJURY_STATUSES.has(player.injuryStatus)) || player.onBye;
  const [whyExpanded, setWhyExpanded] = useState(false);
  const [trendExpanded, setTrendExpanded] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [recommendation, setRecommendation] = useState<Recommendation | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [newsExpanded, setNewsExpanded] = useState(false);
  const [news, setNews] = useState<PlayerNewsItem[] | null | undefined>(undefined);
  const [newsLoading, setNewsLoading] = useState(false);

  async function toggleExpand() {
    if (!expanded && recommendation === undefined && player.sleeperPlayerId && season && seasonType && week) {
      setLoading(true);
      try {
        const espnIdParam = player.espnPlayerId !== null ? `&espnPlayerId=${player.espnPlayerId}` : "";
        const res = await fetch(
          `/api/recommendations/${player.sleeperPlayerId}?season=${season}&seasonType=${seasonType}&week=${week}${espnIdParam}`
        );
        const data = await res.json();
        setRecommendation(data.recommendation ?? null);
      } catch {
        setRecommendation(null);
      } finally {
        setLoading(false);
      }
    }
    setExpanded((e) => !e);
  }

  // ESPN's own real news feed (lib/espn/news.ts) — a different data
  // source from the AI-generated close-call reasoning above, and worth
  // keeping visually distinct rather than merged into the same expand, so
  // it's clear which is ESPN's actual reporting vs this product's own
  // analysis. Only "Rotowire"-type items are shown — the endpoint also
  // returns long-form article content mixed in, not a per-player update.
  async function toggleNews() {
    if (!newsExpanded && news === undefined && player.espnPlayerId !== null) {
      setNewsLoading(true);
      try {
        const res = await fetch(`/api/players/news?playerId=${player.espnPlayerId}`);
        const data = await res.json();
        setNews((data.items ?? []).filter((i: PlayerNewsItem) => i.type === "Rotowire"));
      } catch {
        setNews(null);
      } finally {
        setNewsLoading(false);
      }
    }
    setNewsExpanded((e) => !e);
  }

  return (
    <li className="flex flex-col py-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span>
          <span className="font-medium">{player.name}</span>
          <span className="ml-2 text-chalk-dim">
            {player.position} {player.team ? `· ${player.team}` : ""}
            {player.matchup?.opponentAbbr && (
              <>
                {" "}
                · {player.matchup.isHome ? "vs" : "@"} {player.matchup.opponentAbbr}
                {player.matchup.rating && (
                  <span title="ESPN's raw season-long average points allowed to this position — not adjusted for pace, opponent quality, or garbage time.">
                    {" "}
                    ({player.matchup.rating.average.toFixed(1)} pts/gm allowed to {player.position}, rank #{player.matchup.rating.rank})
                  </span>
                )}
              </>
            )}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-2">
          {onToggleProtect && player.sleeperPlayerId && (
            <button
              onClick={() => onToggleProtect(player.sleeperPlayerId!)}
              title={
                isProtected
                  ? "Protected — Auto-Pilot will never bench or drop this player. Click to unprotect."
                  : "Protect this player — Auto-Pilot will never bench or drop them."
              }
              className={`rounded-full px-2 py-0.5 text-xs font-medium transition-colors ${
                isProtected ? "bg-accent-good/20 text-accent-good" : "bg-board-raised text-chalk-dim hover:text-chalk"
              }`}
            >
              {isProtected ? "Protected" : "Protect"}
            </button>
          )}
          {player.onBye && (
            <span className="rounded-full bg-board-raised px-2 py-0.5 text-xs font-medium text-chalk">
              BYE
            </span>
          )}
          {player.injuryStatus && (
            <span className="rounded-full bg-accent-dim px-2 py-0.5 text-xs font-medium text-accent">
              {player.injuryStatus}
            </span>
          )}
          {player.verdictTrend && (
            <button
              onClick={() => setTrendExpanded((e) => !e)}
              className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                player.verdictTrend === "up" ? "bg-accent-good/20 text-accent-good" : "bg-accent-x/20 text-accent-x"
              }`}
            >
              {player.verdictTrend === "up" ? "▲" : "▼"}
            </button>
          )}
          {holdReason && (
            <button
              onClick={() => setWhyExpanded((e) => !e)}
              className="rounded-full bg-board-raised px-2 py-0.5 text-xs font-medium text-chalk hover:bg-board-raised"
            >
              Why starting? {whyExpanded ? "▲" : "▼"}
            </button>
          )}
          {player.isCloseCall && (
            <button
              onClick={toggleExpand}
              className="rounded-full bg-accent-dim px-2 py-0.5 text-xs font-medium text-accent transition-colors hover:bg-accent/25"
            >
              Close call {expanded ? "▲" : "▼"}
            </button>
          )}
          {player.espnPlayerId !== null && (
            <button
              onClick={toggleNews}
              className="rounded-full bg-board-raised px-2 py-0.5 text-xs font-medium text-chalk hover:bg-board-raised"
            >
              News {newsExpanded ? "▲" : "▼"}
            </button>
          )}
        </div>
      </div>
      {trendExpanded && player.verdictTrendReason && (
        <div className="mt-2 rounded-card bg-board-raised p-3 text-xs text-chalk">
          <p
            className={`mb-1 text-xs font-semibold uppercase tracking-wide ${
              player.verdictTrend === "up" ? "text-accent-good" : "text-accent-x"
            }`}
          >
            {player.verdictTrend === "up" ? "Trending up" : "Trending down"}
          </p>
          <p className="whitespace-pre-line">{player.verdictTrendReason}</p>
        </div>
      )}
      {whyExpanded && holdReason && (
        <div className="mt-2 rounded-card bg-board-raised p-3 text-xs text-chalk">{holdReason}</div>
      )}
      {expanded && (
        <div className="mt-2 rounded-card bg-board-raised p-3 text-xs text-chalk">
          {loading && "Thinking…"}
          {!loading && recommendation && (
            <>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-accent">
                {recommendation.verdict.replace("-", " ")}
              </p>
              <p className="whitespace-pre-line">{recommendation.reasoning_markdown}</p>
            </>
          )}
          {!loading && recommendation === null && "No reasoning available for this player yet."}
        </div>
      )}
      {newsExpanded && (
        <div className="mt-2 flex flex-col gap-2 rounded-card bg-board-raised p-3 text-xs text-chalk">
          {newsLoading && "Loading…"}
          {!newsLoading && news && news.length === 0 && "No recent news for this player."}
          {!newsLoading && news === null && "Couldn't load news."}
          {!newsLoading &&
            news &&
            news.slice(0, 5).map((item, i) => (
              <div key={i}>
                <p>{item.headline}</p>
                <p className="mt-0.5 text-[10px] text-chalk-dim">{formatProcessDate(item.published)}</p>
              </div>
            ))}
        </div>
      )}
      {engineSwap && onEngineSwap && (
        <div className="mt-2 flex items-center justify-between gap-2 border-t border-dashed border-wire pt-2">
          <p className="text-xs text-accent">▲ {engineSwap.reason}</p>
          <button
            onClick={() => onEngineSwap(engineSwap.starterEspnPlayerId, engineSwap.benchEspnPlayerId)}
            disabled={phase !== "idle"}
            className="shrink-0 rounded-full bg-accent px-2.5 py-1 text-xs font-medium text-board-deep disabled:opacity-50"
          >
            {locked ? "🔒 Upgrade" : phase === "busy" ? "Swapping…" : phase === "success" ? "✓ Done" : "Swap"}
          </button>
        </div>
      )}
      {!engineSwap && suggestion && onSwap && (
        <SuggestionRow
          suggestion={suggestion}
          phase={phase}
          locked={!!locked}
          verb="Swap"
          onExecute={() => onSwap(player, suggestion.benchPlayer)}
        />
      )}
      {!engineSwap && needsHelp && freeAgentFallback && (
        <div className="mt-2 flex items-center justify-between gap-2 border-t border-dashed border-wire pt-2">
          <p className="text-xs text-accent-x">
            ⚠ No bench option — {freeAgentFallback.addName} is available as a free agent.
          </p>
          <button onClick={() => player.position && onJumpToFreeAgents?.(player.position)} className="shrink-0 text-xs underline">
            Browse →
          </button>
        </div>
      )}
      {bench && lookup && phaseFor && onSwap && (
        <BenchPickerToggle
          label="Change"
          candidates={rankedCandidates(bench.filter((b) => b.position === player.position), lookup)}
          phaseFor={phaseFor}
          locked={!!locked}
          onPick={(benchPlayer) => onSwap(player, benchPlayer)}
        />
      )}
    </li>
  );
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<main className="px-6 py-16 text-center text-chalk-dim">Loading…</main>}>
      <DashboardContent />
    </Suspense>
  );
}

import { useEffect, useRef, useState, type ReactNode } from "react";
import { callBackground } from "@/lib/messages";
import { withTimeout } from "@/lib/withTimeout";
import { sendEspnTransaction, sendEspnUpdateBid } from "@/lib/espnWrite";
import { WEB_APP_URL } from "@/lib/config";
import { FreeAgentBrowser } from "@/components/sidebar/FreeAgentBrowser";
import { AutopilotSummarySection } from "@/components/sidebar/AutopilotSummarySection";
import type { SyncedRosterPlayer } from "@/lib/useEspnRoster";
import type { DraftBoardEntry, WaiverSuggestion, IRSuggestion, SwapDecision, LeagueActivityEntry, EspnRecommendation, PlayerNewsItem, PlayerMatchup, MyLeague } from "@/lib/backendApi";
import type { EmptyStarterSlot, EspnFreeAgent, EspnPendingTransaction } from "@/lib/espnParse";
import { FREE_AGENT_POSITIONS } from "@/lib/espnParse";
import type { EspnTransactionItem } from "@/lib/espnWrite";

// Every backend route this file calls that requires a real `leagues` row
// (suggestions, league activity — unlike the roster itself, which comes
// straight from intercepting ESPN's own page traffic and needs no backend
// row at all) returns this exact string when no such row exists yet, i.e.
// this league was never connected via the AUTOPILOT banner above. Suppressed
// rather than shown as a red error in those two spots — it's not broken,
// and the banner already explains what to do; showing the same "not
// connected" fact three times in one sidebar is just noise.
const LEAGUE_NOT_CONNECTED_ERROR = "League not found.";

const POSITION_ORDER = ["QB", "RB", "WR", "TE", "D/ST", "K"];
const SEASON = String(new Date().getFullYear());
// Mirrors lib/espn/client.ts's IR_SLOT_ID exactly — confirmed via a real
// captured move-to-IR/back-to-bench/back-to-IR sequence (a plain LINEUP
// item, same as any other lineup move, just targeting this slot).
const IR_SLOT_ID = 21;
// Bench(20)/IR(21) added on top of FREE_AGENT_POSITIONS's starter-only
// slots — mirrors the web dashboard's identical helper.
function lineupSlotLabel(slotId: number): string {
  if (slotId === 20) return "Bench";
  if (slotId === IR_SLOT_ID) return "IR";
  return FREE_AGENT_POSITIONS.find((p) => p.slotId === slotId)?.label ?? `slot ${slotId}`;
}

// Mirrors lib/autopilot/lineupDecisions.ts's identical constant — used only
// to decide when to show the free-agent fallback below (a starter who's
// OUT/IR with no engine swap decision, meaning the engine found nothing to
// compare against on the bench).
const OUT_INJURY_STATUSES = new Set(["OUT", "INJURY_RESERVE"]);

interface BoardLookup {
  bySleeperId: Map<string, DraftBoardEntry>;
  byPosition: Map<string, DraftBoardEntry[]>; // sorted by rank ascending
}

interface SyncedRosterPlanProps {
  players: SyncedRosterPlayer[];
  leagueId: string | null;
  teamId: number | null;
  scoringPeriodId: number | null;
  espnSeasonId: string | null;
  memberId: string | null;
  emptyStarterSlots: EmptyStarterSlot[];
  leagueName: string | null;
  waiverRank: number | null;
  pendingTransactions: EspnPendingTransaction[];
  leagueSize: number | null;
  isFaabLeague: boolean;
  onLineupSwap: (updates: Array<{ espnPlayerId: number; lineupSlotId: number }>) => void;
}

// Once a real ESPN roster exists (the draft's happened), a page of empty
// slots asking you to plan a draft that already occurred is actively
// unhelpful — this replaces that with the real roster, annotated with real
// current draft-board rank + real ESPN injury status, and same-position
// suggestions computed from real data only (never a fabricated "this
// player got hurt" narrative — see InsightsSection for why that's not
// something this project can build honestly right now).
export function SyncedRosterPlan({
  players,
  leagueId,
  teamId,
  scoringPeriodId,
  espnSeasonId,
  memberId,
  emptyStarterSlots,
  leagueName,
  waiverRank,
  pendingTransactions,
  leagueSize,
  isFaabLeague,
  onLineupSwap,
}: SyncedRosterPlanProps) {
  const [board, setBoard] = useState<DraftBoardEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [swapError, setSwapError] = useState<string | null>(null);
  // One combined state instead of two separate nullable ones (busy/success)
  // — a player can only ever be in one phase at a time, and keeping that as
  // a type invariant rules out them ever going out of sync with each other.
  // Tracks every player id the transaction touches (both sides of a swap,
  // not just the one clicked) — a starter/bench swap moves each of them to
  // the OTHER section as soon as onLineupSwap applies (same render the
  // success phase lands in, since React 18 batches the two setState calls
  // together), so a single tracked id would end up unmatched by either
  // section's row the instant it mattered.
  const [action, setAction] = useState<{ espnPlayerIds: number[]; phase: "busy" | "success" } | null>(null);
  // Names for players not on the current roster (a pending ADD's target
  // isn't in `players` yet) — populated only from free agents this session
  // has actually clicked Add on (see handleAddDrop), not a general lookup.
  // A pending claim from before this session, or made directly on ESPN,
  // falls back to a numeric label in the Pending Moves list below rather
  // than fetching a name specially — a real gap, not a bug, kept small on
  // purpose rather than adding a whole second free-agent-by-id fetch path
  // for what's mostly a cosmetic gap.
  const [knownNames, setKnownNames] = useState<Map<number, string>>(new Map());
  // null (still loading) is treated the same as false everywhere this is
  // read (see executeLineupItems and the `locked` props below) — there's
  // no "assume yes while we wait" path, only "assume no until confirmed."
  const [entitled, setEntitled] = useState<boolean | null>(null);
  // Free for every connected ESPN league (see the route's own comment) —
  // unlike `entitled`, this never gates whether a suggestion is fetched or
  // shown, only whether handleWaiverSuggestion/handleIRSuggestion's button
  // actually executes it.
  const [waiverSuggestions, setWaiverSuggestions] = useState<WaiverSuggestion[] | null>(null);
  const [irSuggestions, setIRSuggestions] = useState<IRSuggestion[] | null>(null);
  const [swapDecisions, setSwapDecisions] = useState<SwapDecision[] | null>(null);
  const [espnRecommendation, setEspnRecommendation] = useState<EspnRecommendation | null | undefined>(undefined);
  // Keyed by espnPlayerId — bye-week and weekly-matchup context, same data
  // the web dashboard's roster view shows, merged onto this sidebar's
  // live-scraped roster rows (see RosterPlayerRow's matchup prop) rather
  // than duplicated into a second roster fetch.
  const [matchupByEspnPlayerId, setMatchupByEspnPlayerId] = useState<Map<number, PlayerMatchup>>(new Map());
  const [suggestionsError, setSuggestionsError] = useState<string | null>(null);
  // Scroll target for a starter's "no bench option, browse free agents"
  // fallback below — FreeAgentBrowser manages its own position selection
  // internally, so this only jumps the panel there rather than
  // pre-selecting a position (matches this codebase's minimal-cross-
  // reference scoping for that feature).
  const freeAgentsRef = useRef<HTMLDivElement>(null);
  function jumpToFreeAgents() {
    freeAgentsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  // League-wide (every team's moves, not just this one) — see
  // backendApi.ts's fetchLeagueActivity comment.
  const [leagueActivity, setLeagueActivity] = useState<LeagueActivityEntry[] | null>(null);
  const [leagueActivityError, setLeagueActivityError] = useState<string | null>(null);
  // A standing "never touch this player" preference — mirrors the web
  // dashboard's identical feature.
  const [protectedIds, setProtectedIds] = useState<Set<string> | null>(null);

  useEffect(() => {
    withTimeout(
      callBackground<{ board: DraftBoardEntry[] }>({ type: "backend:draftBoard", season: SEASON }),
      10000,
      "Couldn't reach 4th & Long's servers."
    )
      .then((data) => setBoard(data.board))
      .catch((err) => setError(err instanceof Error ? err.message : "Something went wrong."));

    callBackground<{ entitled: boolean }>({ type: "backend:autopilotStatus" })
      .then((data) => setEntitled(data.entitled))
      .catch(() => setEntitled(false));
  }, []);

  useEffect(() => {
    if (!leagueId) return;
    withTimeout(
      callBackground<{
        waiverDecisions: WaiverSuggestion[];
        irDecisions: IRSuggestion[];
        swapDecisions: SwapDecision[];
        espnRecommendation: EspnRecommendation | null;
        matchups: PlayerMatchup[];
      }>({
        type: "backend:suggestions",
        leagueId,
      }),
      10000,
      "Couldn't reach 4th & Long's servers."
    )
      .then((data) => {
        setWaiverSuggestions(data.waiverDecisions);
        setIRSuggestions(data.irDecisions);
        setSwapDecisions(data.swapDecisions);
        setEspnRecommendation(data.espnRecommendation);
        setMatchupByEspnPlayerId(new Map(data.matchups.map((m) => [m.espnPlayerId, m])));
      })
      .catch((err) => setSuggestionsError(err instanceof Error ? err.message : "Something went wrong."));
  }, [leagueId]);

  useEffect(() => {
    if (!leagueId) return;
    withTimeout(
      callBackground<{ entries: LeagueActivityEntry[] }>({ type: "backend:leagueActivity", leagueId }),
      10000,
      "Couldn't reach 4th & Long's servers."
    )
      .then((data) => setLeagueActivity(data.entries))
      .catch((err) => setLeagueActivityError(err instanceof Error ? err.message : "Something went wrong."));
  }, [leagueId]);

  useEffect(() => {
    if (!leagueId) {
      setProtectedIds(null);
      return;
    }
    callBackground<{ sleeperPlayerIds: string[] }>({ type: "backend:protectedPlayers", leagueId })
      .then((data) => setProtectedIds(new Set(data.sleeperPlayerIds)))
      .catch(() => setProtectedIds(new Set()));
  }, [leagueId]);

  async function toggleProtect(sleeperPlayerId: string) {
    if (!leagueId || !protectedIds) return;
    const isProtected = protectedIds.has(sleeperPlayerId);
    // Optimistic — a plain preference toggle, not a real ESPN transaction,
    // so there's no busy/success phase worth showing.
    setProtectedIds((prev) => {
      const next = new Set(prev);
      if (isProtected) next.delete(sleeperPlayerId);
      else next.add(sleeperPlayerId);
      return next;
    });
    try {
      await callBackground({ type: "backend:setPlayerProtected", leagueId, sleeperPlayerId, protect: !isProtected });
    } catch {
      setProtectedIds((prev) => {
        const next = new Set(prev);
        if (isProtected) next.add(sleeperPlayerId);
        else next.delete(sleeperPlayerId);
        return next;
      });
    }
  }

  // Best-effort, never lets a logging failure surface as if the roster
  // action itself failed — see backendApi.ts's logAuditEvent doc comment.
  function logAudit(action: string, items: EspnTransactionItem[], resultStatus: "success" | "error", responseOrError: unknown) {
    if (!leagueId || !teamId) return;
    callBackground({
      type: "backend:logAuditEvent",
      entry: {
        actor: "user",
        espnLeagueId: leagueId,
        espnTeamId: teamId,
        action,
        requestPayload: { items },
        resultStatus,
        ...(resultStatus === "success" ? { responsePayload: responseOrError } : { errorMessage: String(responseOrError) }),
      },
    }).catch(() => {});
  }

  // Shared by handleSwap/handleFill (ROSTER-type, always instant) and
  // handleAddDrop (WAIVER-type, often goes PENDING, or FREEAGENT-type,
  // confirmed always instant — see the branch below for why PENDING needs
  // different handling, not just a variant of the same success path).
  async function executeTransaction(
    actionKind: string,
    transactionType: "ROSTER" | "WAIVER" | "FREEAGENT",
    items: EspnTransactionItem[],
    bidAmount: number | null = null
  ) {
    const actionPlayerIds = items.map((item) => item.playerId);
    setSwapError(null);
    // This write goes straight from the browser to ESPN's API (see below) —
    // it never touches our backend, so there's no server-side checkpoint to
    // gate it at. This client-side check is the only place that can, which
    // is why it's re-verified here rather than only trusted from the
    // `locked` prop the button rendered with (that prop can go stale;
    // clicking always re-checks the state actually held right now).
    if (!entitled) {
      const params = new URLSearchParams({ leagueName: leagueName ?? "" });
      window.open(`${WEB_APP_URL}/extension/upgrade?${params.toString()}`, "_blank");
      return;
    }
    // Surfaced instead of silently no-op'ing: every one of these normally
    // arrives from the same intercepted mRoster/mTeam payload (see
    // useEspnRoster), all at once — if exactly one is missing, that says
    // something specific about what ESPN's response didn't include this
    // time, worth seeing rather than guessing at. Checked individually
    // (not via one combined condition) so each also narrows its own
    // variable's type for the sendEspnTransaction call below.
    if (!leagueId) return setSwapError("Can't execute yet — missing league id. Try reloading the ESPN page.");
    if (!teamId) return setSwapError("Can't execute yet — missing team id. Try reloading the ESPN page.");
    if (!espnSeasonId) return setSwapError("Can't execute yet — missing season. Try reloading the ESPN page.");
    if (scoringPeriodId === null) return setSwapError("Can't execute yet — missing scoring period. Try reloading the ESPN page.");
    if (!memberId) return setSwapError("Can't execute yet — missing member id. Try reloading the ESPN page.");

    setAction({ espnPlayerIds: actionPlayerIds, phase: "busy" });
    try {
      const result = await withTimeout(
        sendEspnTransaction(leagueId, espnSeasonId, {
          isLeagueManager: false,
          teamId,
          type: transactionType,
          memberId,
          scoringPeriodId,
          executionType: "EXECUTE",
          items,
          ...(transactionType === "WAIVER" ? { bidAmount } : {}),
        }),
        10000,
        "Couldn't reach ESPN."
      );
      logAudit(actionKind, items, "success", result);
      if (result.isPending && transactionType === "ROSTER") {
        // NOT confirmed against a real capture — lib/espn/write.ts's own
        // comment says the opposite (every ROSTER capture on hand so far
        // executed instantly or failed outright, never pending). This is a
        // defensive branch, not a documented case: the reported bug (button
        // stuck on success until a manual refresh) is consistent with ESPN
        // queuing a locked-game lineup change the same way it queues a
        // waiver claim, but that specific cause hasn't been captured live.
        // Handling it defensively costs nothing if it never actually
        // happens — this branch just never fires — and fixes the stuck
        // button outright if it does. Unlike the WAIVER case below, nothing
        // changed on the roster and there's no "Pending Moves" section for
        // lineup swaps to land in, so leaving this row showing
        // success/"Swapped" would be false regardless — reset to idle
        // instead of leaving the button stuck until a manual reload (the
        // bug this replaced).
        setAction(null);
        setSwapError("ESPN queued this move instead of applying it — likely because that player's game has already started. Nothing changed on your roster yet.");
        return;
      }
      setAction({ espnPlayerIds: actionPlayerIds, phase: "success" });
      if (result.isPending) {
        // A waiver claim doesn't actually change the roster yet — it's
        // queued for later processing (could be days), confirmed by a real
        // captured claim coming back status:"PENDING". Calling
        // onLineupSwap or reloading here would be actively misleading:
        // there's nothing new on the roster to reflect yet, and a reload
        // would just show the exact same team, easy to misread as "it
        // didn't work." The success state above is left showing instead of
        // being handed off to a reload.
        return;
      }
      onLineupSwap(result.items.map((item) => ({ espnPlayerId: item.playerId, lineupSlotId: item.toLineupSlotId })));
      // This write goes straight to ESPN's API from MAIN-world fetch (see
      // espn-interceptor.content.ts) — it never goes through ESPN's own
      // page's React/Redux state, the same way this extension never writes
      // to it for anything else either. That means the real ESPN UI behind
      // this sidebar has no idea anything changed and will keep showing
      // the old lineup until something reloads it. A full reload is the
      // only way to guarantee that page catches up — held off briefly so
      // the success state above is actually visible first. Sidebar.tsx
      // persists open/tab to sessionStorage on every change, which
      // survives this reload, so the panel comes back open on this same
      // tab instead of landing closed.
      setTimeout(() => location.reload(), 900);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Something went wrong.";
      logAudit(actionKind, items, "error", message);
      setSwapError(message);
      setAction(null);
    }
  }

  // Only the "bench" suggestion source (see findSuggestion) can be executed
  // directly — both players are already on this roster, so both
  // espnPlayerId/lineupSlotId are known. A "board" suggestion (someone else's
  // free agent, ranked ahead league-wide) would need an add+drop transaction
  // instead of a lineup move, which needs that player's ESPN numeric id — the
  // draft board only carries sleeperPlayerId today, and nothing yet resolves
  // one to the other outside the draft-day flow. Executing those stays a
  // manual "go do this on ESPN" suggestion until that lookup exists.
  function handleSwap(starter: SyncedRosterPlayer, bench: SyncedRosterPlayer) {
    return executeTransaction("lineup_swap", "ROSTER", [
      { playerId: starter.espnPlayerId, type: "LINEUP", fromLineupSlotId: starter.lineupSlotId, toLineupSlotId: bench.lineupSlotId },
      { playerId: bench.espnPlayerId, type: "LINEUP", fromLineupSlotId: bench.lineupSlotId, toLineupSlotId: starter.lineupSlotId },
    ]);
  }

  // No starter to bench here — the slot was already empty, so this is a
  // single-item move instead of handleSwap's two-item pair.
  function handleFill(emptySlot: EmptyStarterSlot, bench: SyncedRosterPlayer) {
    return executeTransaction("lineup_fill", "ROSTER", [
      { playerId: bench.espnPlayerId, type: "LINEUP", fromLineupSlotId: bench.lineupSlotId, toLineupSlotId: emptySlot.lineupSlotId },
    ]);
  }

  // The suggestion only carries the player's id/name/reason, not their
  // current lineupSlotId (the web app's equivalent route re-fetches fresh
  // from ESPN server-side instead of trusting a client-supplied slot id —
  // this write path has no backend round-trip to do that in, so it looks
  // the player up in `players`, which useEspnRoster keeps live from actual
  // ESPN interception, same trust level as handleSwap/handleFill's own
  // already-resolved bench objects).
  function handleIRSuggestion(suggestion: IRSuggestion) {
    const bench = players.find((p) => p.espnPlayerId === suggestion.benchEspnPlayerId);
    if (!bench) return setSwapError("Your roster changed — reload and try again.");
    return executeTransaction("lineup_move_to_ir", "ROSTER", [
      { playerId: bench.espnPlayerId, type: "LINEUP", fromLineupSlotId: bench.lineupSlotId, toLineupSlotId: IR_SLOT_ID },
    ]);
  }

  // Auto-Pilot's real decision engine's own swap suggestion (see
  // lib/autopilot/lineupDecisions.ts) — same re-check-against-live-roster
  // discipline as handleIRSuggestion above, since the decision only carries
  // ids/names/reason, not a trusted-fresh lineupSlotId.
  function handleEngineSwap(decision: SwapDecision) {
    const starter = players.find((p) => p.espnPlayerId === decision.starterEspnPlayerId);
    const bench = players.find((p) => p.espnPlayerId === decision.benchEspnPlayerId);
    if (!starter || !bench) return setSwapError("Your roster changed — reload and try again.");
    return handleSwap(starter, bench);
  }

  // ESPN's own recommendation (see backendApi.ts's EspnRecommendation) can
  // bundle several moves in one transaction (confirmed: a real capture had
  // 3). Same re-check-against-live-roster discipline as handleIRSuggestion
  // — the recommendation's own fromLineupSlotId is a moment-old snapshot,
  // not trusted directly.
  function handleEspnRecommendation(recommendation: EspnRecommendation) {
    const items: EspnTransactionItem[] = [];
    for (const move of recommendation.items) {
      const player = players.find((p) => p.espnPlayerId === move.espnPlayerId);
      if (!player || player.lineupSlotId !== move.fromLineupSlotId) {
        setSwapError("Your roster changed — reload and try again.");
        return;
      }
      items.push({ playerId: player.espnPlayerId, type: "LINEUP", fromLineupSlotId: player.lineupSlotId, toLineupSlotId: move.toLineupSlotId });
    }
    return executeTransaction("lineup_espn_recommendation", "ROSTER", items);
  }

  // A single transaction carrying both an ADD and a DROP item together,
  // not two separate transactions — confirmed against real captures of
  // both cases this branches on. freeAgent.status ("FREEAGENT" or
  // "WAIVERS", from ESPN's own kona_player_info response) picks which:
  // sending WAIVER-type for a genuinely uncontested player gets rejected
  // outright by ESPN ("<player> is not on waivers", confirmed via a real
  // capture) — they're two different transaction types, not the same one
  // executing differently. bidAmount: real for a FAAB league (confirmed
  // via a real captured bid, see lib/espnWrite.ts), stays null for the
  // rotating-priority case (also confirmed). FREEAGENT never sends
  // bidAmount at all, confirmed by its own real capture.
  function handleAddDrop(freeAgent: EspnFreeAgent, drop: SyncedRosterPlayer, bidAmount: number | null = null) {
    setKnownNames((prev) => new Map(prev).set(freeAgent.espnPlayerId, freeAgent.name));
    const transactionType = freeAgent.status === "FREEAGENT" ? "FREEAGENT" : "WAIVER";
    return executeTransaction(
      "add_drop",
      transactionType,
      [
        { playerId: freeAgent.espnPlayerId, type: "ADD", toTeamId: teamId ?? undefined },
        { playerId: drop.espnPlayerId, type: "DROP", fromTeamId: teamId ?? undefined },
      ],
      bidAmount
    );
  }

  // Same shape as handleAddDrop, sourced from a WaiverSuggestion (backend/
  // suggestions, the free lib/autopilot/waiverDecisions.ts engine) instead
  // of a FreeAgentBrowser pick — no full EspnFreeAgent object exists for a
  // suggestion (it never went through a live free-agent search response),
  // so this builds the transaction items directly from the ids/names/status
  // the suggestion already carries rather than needing one.
  function handleWaiverSuggestion(suggestion: WaiverSuggestion, bidAmount: number | null = null) {
    setKnownNames((prev) => new Map(prev).set(suggestion.addEspnPlayerId, suggestion.addName));
    const transactionType = suggestion.addStatus === "FREEAGENT" ? "FREEAGENT" : "WAIVER";
    return executeTransaction(
      "add_drop",
      transactionType,
      [
        { playerId: suggestion.addEspnPlayerId, type: "ADD", toTeamId: teamId ?? undefined },
        { playerId: suggestion.dropEspnPlayerId, type: "DROP", fromTeamId: teamId ?? undefined },
      ],
      bidAmount
    );
  }

  // Cancelling/updating a pending claim doesn't fit executeTransaction's
  // generic post-success handling (that path assumes ADD/DROP/LINEUP item
  // semantics to hand off to onLineupSwap) — these two are standalone,
  // same auth/entitlement/busy-state discipline, simpler success path
  // (nothing on the live roster changed, just the pending-claim list,
  // which the next poll tick picks up on its own).
  async function handleCancelClaim(transactionId: string, involvedIds: number[]) {
    if (!entitled) {
      const params = new URLSearchParams({ leagueName: leagueName ?? "" });
      window.open(`${WEB_APP_URL}/extension/upgrade?${params.toString()}`, "_blank");
      return;
    }
    if (!leagueId || !teamId || !espnSeasonId || scoringPeriodId === null || !memberId) {
      setSwapError("Can't execute yet — missing league context. Try reloading the ESPN page.");
      return;
    }
    setSwapError(null);
    setAction({ espnPlayerIds: involvedIds, phase: "busy" });
    try {
      const result = await withTimeout(
        sendEspnTransaction(leagueId, espnSeasonId, {
          isLeagueManager: false,
          teamId,
          type: "WAIVER",
          memberId,
          scoringPeriodId,
          executionType: "CANCEL",
          relatedTransactionId: transactionId,
        }),
        10000,
        "Couldn't reach ESPN."
      );
      logAudit("waiver_cancel", [], "success", result);
      setAction({ espnPlayerIds: involvedIds, phase: "success" });
      setTimeout(() => location.reload(), 900);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Something went wrong.";
      logAudit("waiver_cancel", [], "error", message);
      setSwapError(message);
      setAction(null);
    }
  }

  async function handleUpdateBid(transactionId: string, bidAmount: number, involvedIds: number[]) {
    if (!entitled) {
      const params = new URLSearchParams({ leagueName: leagueName ?? "" });
      window.open(`${WEB_APP_URL}/extension/upgrade?${params.toString()}`, "_blank");
      return;
    }
    if (!leagueId || !teamId || !espnSeasonId) {
      setSwapError("Can't execute yet — missing league context. Try reloading the ESPN page.");
      return;
    }
    setSwapError(null);
    setAction({ espnPlayerIds: involvedIds, phase: "busy" });
    try {
      const result = await withTimeout(sendEspnUpdateBid(leagueId, espnSeasonId, teamId, transactionId, bidAmount), 10000, "Couldn't reach ESPN.");
      logAudit("waiver_update_bid", [], "success", result);
      setAction({ espnPlayerIds: involvedIds, phase: "success" });
      setTimeout(() => location.reload(), 900);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Something went wrong.";
      logAudit("waiver_update_bid", [], "error", message);
      setSwapError(message);
      setAction(null);
    }
  }

  function resolvePlayerName(espnPlayerId: number): string {
    return (
      players.find((p) => p.espnPlayerId === espnPlayerId)?.name ??
      knownNames.get(espnPlayerId) ??
      `Player #${espnPlayerId}`
    );
  }

  if (error) return <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{error}</p>;
  if (board === null) return <p style={{ color: "var(--chalk-dim)", fontSize: 12, margin: 0 }}>Loading…</p>;

  const lookup: BoardLookup = { bySleeperId: new Map(), byPosition: new Map() };
  for (const e of board) {
    lookup.bySleeperId.set(e.sleeperPlayerId, e);
    const list = lookup.byPosition.get(e.position) ?? [];
    list.push(e);
    lookup.byPosition.set(e.position, list);
  }

  const rosterIds = new Set(players.map((p) => p.sleeperPlayerId).filter((id): id is string => id !== null));
  const starters = players.filter((p) => p.isStarter);
  const bench = players.filter((p) => !p.isStarter);

  function phaseFor(espnPlayerId: number): "idle" | "busy" | "success" {
    return action?.espnPlayerIds.includes(espnPlayerId) ? action.phase : "idle";
  }

  // Cross-referenced into FreeAgentBrowser so a player already claimed
  // doesn't show a live "Add" button — confirmed against a real capture
  // that a player with a pending claim still appears in the free-agent
  // browse results (onTeamId stays 0 until the claim actually processes),
  // so without this check the exact bug reported would repeat: the extension
  // showing someone as available with no indication a claim is already in.
  const pendingAddIds = new Set(
    pendingTransactions.flatMap((t) => t.items.filter((i) => i.type === "ADD").map((i) => i.espnPlayerId))
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {leagueId && teamId && <AutopilotBanner leagueId={leagueId} teamId={teamId} leagueName={leagueName} />}
      {leagueId && teamId && (
        <AutopilotSummarySection
          leagueId={leagueId}
          teamId={teamId}
          waiverSuggestions={waiverSuggestions}
          irSuggestions={irSuggestions}
          swapDecisions={swapDecisions}
        />
      )}

      {swapError && <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{swapError}</p>}

      {pendingTransactions.length > 0 && (
        <section>
          <h3 style={sectionHeaderStyle}>
            PENDING MOVES{waiverRank !== null ? ` · Waiver priority #${waiverRank}` : ""}
          </h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {pendingTransactions.map((t) => {
              const involvedIds = t.items.map((item) => item.espnPlayerId);
              return (
                <PendingMoveRow
                  key={t.id}
                  transaction={t}
                  isFaabLeague={isFaabLeague}
                  resolvePlayerName={resolvePlayerName}
                  phase={phaseFor(involvedIds[0] ?? -1)}
                  locked={!entitled}
                  onCancel={() => handleCancelClaim(t.id, involvedIds)}
                  onUpdateBid={(bidAmount) => handleUpdateBid(t.id, bidAmount, involvedIds)}
                />
              );
            })}
          </div>
        </section>
      )}

      <section>
        <h3 style={sectionHeaderStyle}>STARTERS</h3>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {starters.map((p, i) => {
            const suggestion = findSuggestion(p.position, p.sleeperPlayerId, lookup, rosterIds, bench);
            const engineSwap = swapDecisions?.find((d) => d.starterEspnPlayerId === p.espnPlayerId);
            const freeAgentFallback = p.position ? waiverSuggestions?.find((w) => w.position === p.position) : undefined;
            return (
              <RosterPlayerRow
                key={`${p.sleeperPlayerId ?? p.name}-${i}`}
                player={p}
                entry={p.sleeperPlayerId ? lookup.bySleeperId.get(p.sleeperPlayerId) : undefined}
                suggestion={suggestion}
                matchup={matchupByEspnPlayerId.get(p.espnPlayerId)}
                phase={phaseFor(p.espnPlayerId)}
                locked={!entitled}
                onExecute={suggestion?.source === "bench" ? () => handleSwap(p, suggestion.benchPlayer) : undefined}
                engineSwap={engineSwap}
                onEngineSwap={engineSwap ? () => handleEngineSwap(engineSwap) : undefined}
                freeAgentFallback={freeAgentFallback}
                onJumpToFreeAgents={jumpToFreeAgents}
                isProtected={!!(p.sleeperPlayerId && protectedIds?.has(p.sleeperPlayerId))}
                onToggleProtect={p.sleeperPlayerId ? () => toggleProtect(p.sleeperPlayerId!) : undefined}
              />
            );
          })}
          {emptyStarterSlots.map((slot, i) => {
            const suggestion = findSuggestion(slot.position, null, lookup, rosterIds, bench);
            return (
              <EmptySlotRow
                key={`empty-${slot.lineupSlotId}-${i}`}
                position={slot.position}
                suggestion={suggestion}
                phase={suggestion?.source === "bench" ? phaseFor(suggestion.benchPlayer.espnPlayerId) : "idle"}
                locked={!entitled}
                onExecute={suggestion?.source === "bench" ? () => handleFill(slot, suggestion.benchPlayer) : undefined}
              />
            );
          })}
        </div>
      </section>

      {bench.length > 0 && (
        <section>
          <h3 style={sectionHeaderStyle}>BENCH</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {bench.map((p, i) => (
              <RosterPlayerRow
                key={`${p.sleeperPlayerId ?? p.name}-${i}`}
                player={p}
                entry={p.sleeperPlayerId ? lookup.bySleeperId.get(p.sleeperPlayerId) : undefined}
                matchup={matchupByEspnPlayerId.get(p.espnPlayerId)}
                phase={phaseFor(p.espnPlayerId)}
                locked={!entitled}
                isProtected={!!(p.sleeperPlayerId && protectedIds?.has(p.sleeperPlayerId))}
                onToggleProtect={p.sleeperPlayerId ? () => toggleProtect(p.sleeperPlayerId!) : undefined}
              />
            ))}
          </div>
        </section>
      )}

      {suggestionsError && suggestionsError !== LEAGUE_NOT_CONNECTED_ERROR && (
        <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{suggestionsError}</p>
      )}
      {espnRecommendation && (
        <section>
          <h3 style={sectionHeaderStyle}>ESPN RECOMMENDS</h3>
          <EspnRecommendationCard
            recommendation={espnRecommendation}
            phase={phaseFor(espnRecommendation.items[0]?.espnPlayerId ?? -1)}
            locked={!entitled}
            onExecute={() => handleEspnRecommendation(espnRecommendation)}
          />
        </section>
      )}
      {irSuggestions && irSuggestions.length > 0 && (
        <section>
          <h3 style={sectionHeaderStyle}>IR SUGGESTIONS</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {irSuggestions.map((s) => (
              <IRSuggestionRow
                key={s.benchEspnPlayerId}
                suggestion={s}
                phase={phaseFor(s.benchEspnPlayerId)}
                locked={!entitled}
                onExecute={() => handleIRSuggestion(s)}
              />
            ))}
          </div>
        </section>
      )}

      {waiverSuggestions && waiverSuggestions.length > 0 && (
        <section>
          <h3 style={sectionHeaderStyle}>WAIVER SUGGESTIONS</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {waiverSuggestions.map((s) => (
              <WaiverSuggestionRow
                key={s.addEspnPlayerId}
                suggestion={s}
                phase={phaseFor(s.addEspnPlayerId)}
                locked={!entitled}
                isFaabLeague={isFaabLeague}
                onExecute={(bidAmount) => handleWaiverSuggestion(s, bidAmount)}
              />
            ))}
          </div>
        </section>
      )}

      {leagueActivityError && leagueActivityError !== LEAGUE_NOT_CONNECTED_ERROR && (
        <p style={{ color: "var(--accent-x)", fontSize: 12, margin: 0 }}>{leagueActivityError}</p>
      )}
      {leagueActivity && leagueActivity.length > 0 && (
        <section>
          <h3 style={sectionHeaderStyle}>LEAGUE ACTIVITY</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {leagueActivity.map((entry, i) => (
              <div key={`${entry.topicId}-${i}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ color: entry.label ? "var(--chalk)" : "var(--chalk-dim)", fontSize: 12 }}>
                  {leagueActivityLine(entry)}
                </span>
                <span style={{ flexShrink: 0, color: "var(--chalk-dim)", fontSize: 10 }}>
                  {new Date(entry.date).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {leagueId && espnSeasonId && scoringPeriodId !== null && (
        <section ref={freeAgentsRef}>
          <h3 style={sectionHeaderStyle}>FREE AGENTS</h3>
          <FreeAgentBrowser
            leagueId={leagueId}
            espnSeasonId={espnSeasonId}
            scoringPeriodId={scoringPeriodId}
            bench={bench}
            locked={!entitled}
            phaseFor={phaseFor}
            pendingAddIds={pendingAddIds}
            waiverRank={waiverRank}
            leagueSize={leagueSize}
            isFaabLeague={isFaabLeague}
            onAddDrop={handleAddDrop}
          />
        </section>
      )}
    </div>
  );
}

const sectionHeaderStyle = {
  font: "800 12px var(--font-display)",
  letterSpacing: "0.05em",
  color: "var(--accent-o)",
  margin: "0 0 8px",
} as const;

// Opens the consent screen in a new tab rather than doing anything itself —
// this component never touches ESPN's session cookies. See
// app/(app)/extension/autopilot-connect on the web app for the actual
// disclosure + consent step, and background.ts's autopilot-enable handler
// for the capture that only happens after the user accepts it there.
//
// Fetches myLeagues itself (same call AutopilotPrompt.tsx already makes,
// same "already connected" definition) rather than trusting the presence
// of leagueId/teamId alone — those come from scraping the ESPN page URL,
// which says nothing about whether THIS team has already been connected.
// Without this check the banner showed on every My Team view regardless
// of real connection state, a real bug: it kept telling already-connected,
// Auto-Pilot-enabled users to turn Auto-Pilot on as if nothing had happened.
function AutopilotBanner({ leagueId, teamId, leagueName }: { leagueId: string; teamId: number; leagueName: string | null }) {
  const [myLeagues, setMyLeagues] = useState<MyLeague[] | null>(null);

  useEffect(() => {
    callBackground<{ leagues: MyLeague[] }>({ type: "backend:myLeagues" })
      .then((data) => setMyLeagues(data.leagues))
      .catch(() => setMyLeagues([]));
  }, []);

  if (myLeagues === null) return null;
  const alreadyConnected = myLeagues.some(
    (l) => l.platform === "espn" && l.espn_league_id === leagueId && l.espn_team_id === teamId && l.autopilot_enabled
  );
  if (alreadyConnected) return null;

  const params = new URLSearchParams({
    leagueId,
    teamId: String(teamId),
    season: SEASON,
    leagueName: leagueName ?? "",
  });
  return (
    <a
      href={`${WEB_APP_URL}/extension/autopilot-connect?${params.toString()}`}
      target="_blank"
      rel="noreferrer"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        padding: "10px 12px",
        borderRadius: "var(--radius)",
        border: "1px solid var(--accent-o)",
        background: "var(--board-raised)",
        textDecoration: "none",
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ font: "800 11px var(--font-display)", letterSpacing: "0.03em", color: "var(--accent-o)" }}>
          AUTO-PILOT
        </div>
        <div style={{ fontSize: 11, color: "var(--chalk-dim)", marginTop: 2 }}>
          Turn on automatic lineup/waiver management — $5/mo, optional
        </div>
      </div>
      <span style={{ flexShrink: 0, color: "var(--accent-o)", fontSize: 16 }}>→</span>
    </a>
  );
}

type Suggestion =
  | { label: string; name: string; rank: number; source: "bench"; benchPlayer: SyncedRosterPlayer }
  | { label: string; name: string; rank: number; source: "board" };

// Same-position only — ESPN's real FLEX/bench-slot mechanics aren't fully
// decoded here (see lib/espnParse.ts's isStarter, a simplification of the
// real lineupSlotId), so this deliberately stays conservative: only ever
// compares two players who share an exact position, never suggests a
// cross-position flex swap it can't actually verify is legal.
//
// Takes position/currentSleeperPlayerId rather than a full starter object
// so the same logic covers an empty starter slot too (no player occupying
// it, hence no sleeperPlayerId to look up — currentRank comes out
// undefined, which the comparisons below already treat as "no floor, any
// ranked bench player is an upgrade over nothing").
// ESPN's own confirmed values meaning "not playing this week" — mirrors
// the web dashboard's identical DISPLAY_OUT_STATUSES/lib/autopilot/
// lineupDecisions.ts's OUT_INJURY_STATUSES. Real gap found live,
// 2026-10-07: this suggestion was purely rank-based with no hard-fact
// filter at all — a season-ending IR player's preseason draft rank
// doesn't change just because they can never play again, so a literally
// impossible swap (confirmed: Jaxson Dart, IR, out for the season) could
// show up as "on your bench" here. Narrower than the web dashboard's
// equivalent fix: SyncedRosterPlayer doesn't track onBye/gameLocked at
// all (extension/lib/useEspnRoster.ts), so this only filters what's
// actually available rather than expanding the synced roster shape just
// for this one display helper.
const DISPLAY_OUT_STATUSES = new Set(["OUT", "INJURY_RESERVE"]);

function findSuggestion(
  position: string | null,
  currentSleeperPlayerId: string | null,
  lookup: BoardLookup,
  rosterIds: Set<string>,
  bench: SyncedRosterPlayer[]
): Suggestion | null {
  if (!position) return null;
  const currentRank = currentSleeperPlayerId ? lookup.bySleeperId.get(currentSleeperPlayerId)?.rank : undefined;

  const benchOption = bench
    .filter((b) => b.position === position && b.sleeperPlayerId)
    .filter((b) => b.injuryStatus === null || !DISPLAY_OUT_STATUSES.has(b.injuryStatus))
    .map((b) => ({ player: b, entry: lookup.bySleeperId.get(b.sleeperPlayerId!) }))
    .filter((b): b is { player: SyncedRosterPlayer; entry: DraftBoardEntry } => !!b.entry)
    .sort((a, b) => a.entry.rank - b.entry.rank)[0];
  if (benchOption && (currentRank === undefined || benchOption.entry.rank < currentRank)) {
    return {
      label: "On your bench",
      name: benchOption.player.name ?? benchOption.entry.name,
      rank: benchOption.entry.rank,
      source: "bench",
      benchPlayer: benchOption.player,
    };
  }

  const boardOption = (lookup.byPosition.get(position) ?? []).find((e) => !rosterIds.has(e.sleeperPlayerId));
  if (boardOption && currentRank !== undefined && boardOption.rank < currentRank) {
    return { label: "Ranked ahead league-wide (check availability)", name: boardOption.name, rank: boardOption.rank, source: "board" };
  }

  return null;
}

function formatProcessDate(iso: string | null): string {
  if (!iso) return "soon";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// Mirrors the web dashboard's identical activityLine function — same
// three confirmed message types, same honest fallback for anything else
// (see lib/espn/activity.ts's own comment on what's actually confirmed).
function leagueActivityLine(entry: LeagueActivityEntry): string {
  if (entry.label === "add") return `＋ ${entry.playerName} added${entry.toTeamName ? ` — ${entry.toTeamName}` : ""}`;
  if (entry.label === "drop") return `− ${entry.playerName} dropped${entry.toTeamName ? ` — ${entry.toTeamName}` : ""}`;
  if (entry.label === "waiver processed") return `↻ ${entry.playerName} claimed off waivers${entry.toTeamName ? ` — ${entry.toTeamName}` : ""}`;
  return `League activity (type ${entry.messageTypeId})`;
}

const SUCCESS_COLOR = "#7FB8A0"; // same muted green SyncedRosterPlan's own VERDICT_COLOR-equivalent ("sleeper") used to use — kept consistent with the rest of this file's palette rather than introducing a new one.

function RosterPlayerRow({
  player,
  entry,
  suggestion,
  matchup,
  phase,
  locked,
  onExecute,
  engineSwap,
  onEngineSwap,
  freeAgentFallback,
  onJumpToFreeAgents,
  isProtected,
  onToggleProtect,
}: {
  player: SyncedRosterPlayer;
  entry: DraftBoardEntry | undefined;
  suggestion?: Suggestion | null;
  matchup?: PlayerMatchup;
  phase: "idle" | "busy" | "success";
  locked: boolean;
  onExecute?: () => void;
  // Auto-Pilot's real decision engine's own opinion for this exact
  // starter — takes priority over the local findSuggestion-derived
  // `suggestion` above when present.
  engineSwap?: SwapDecision;
  onEngineSwap?: () => void;
  // A same-position free-agent suggestion, shown only when this starter
  // needs help (OUT/IR/bye) and the engine found no valid bench
  // replacement to swap in instead.
  freeAgentFallback?: WaiverSuggestion;
  onJumpToFreeAgents?: () => void;
  isProtected?: boolean;
  onToggleProtect?: () => void;
}) {
  const needsHelp = (player.injuryStatus !== null && OUT_INJURY_STATUSES.has(player.injuryStatus)) || !!matchup?.onBye;
  const [newsExpanded, setNewsExpanded] = useState(false);
  const [news, setNews] = useState<PlayerNewsItem[] | null | undefined>(undefined);
  const [newsLoading, setNewsLoading] = useState(false);

  // ESPN's own real news feed (backendApi.ts's PlayerNewsItem) — a
  // different data source from the draft-board suggestion above, kept
  // visually separate. Only "Rotowire"-type items shown — the endpoint
  // also mixes in long-form article content, not a per-player update.
  async function toggleNews() {
    if (!newsExpanded && news === undefined) {
      setNewsLoading(true);
      try {
        const data = await callBackground<{ items: PlayerNewsItem[] }>({ type: "backend:playerNews", espnPlayerId: player.espnPlayerId });
        setNews(data.items.filter((i) => i.type === "Rotowire"));
      } catch {
        setNews(null);
      } finally {
        setNewsLoading(false);
      }
    }
    setNewsExpanded((e) => !e);
  }

  return (
    <RowShell phase={phase}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <span style={{ color: "var(--chalk)", fontSize: 13, fontWeight: 600 }}>{player.name}</span>
        {entry && <span style={{ color: "var(--chalk-dim)", fontSize: 11 }}>#{entry.rank}</span>}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 1 }}>
        <span style={{ color: "var(--chalk-dim)", fontSize: 11 }}>
          {player.position} {player.team ? `· ${player.team}` : ""}
          {matchup?.opponentAbbr && (
            <>
              {" "}
              · {matchup.isHome ? "vs" : "@"} {matchup.opponentAbbr}
              {matchup.rating && (
                <span title="ESPN's raw season-long average points allowed to this position — not adjusted for pace, opponent quality, or garbage time.">
                  {" "}
                  ({matchup.rating.average.toFixed(1)} pts/gm allowed to {player.position}, rank #{matchup.rating.rank})
                </span>
              )}
            </>
          )}
        </span>
        {onToggleProtect && (
          <button
            onClick={onToggleProtect}
            title={
              isProtected
                ? "Protected — Auto-Pilot will never bench or drop this player. Click to unprotect."
                : "Protect this player — Auto-Pilot will never bench or drop them."
            }
            style={{
              font: "700 9px var(--font-body)",
              letterSpacing: "0.04em",
              color: isProtected ? "var(--accent-good)" : "var(--chalk-dim)",
              border: `1px solid ${isProtected ? "var(--accent-good)" : "var(--wire)"}`,
              borderRadius: 4,
              padding: "1px 4px",
              background: "none",
              cursor: "pointer",
            }}
          >
            {isProtected ? "Protected" : "Protect"}
          </button>
        )}
        {matchup?.onBye && (
          <span
            style={{
              font: "700 9px var(--font-body)",
              letterSpacing: "0.04em",
              color: "var(--chalk-dim)",
              border: "1px solid var(--wire)",
              borderRadius: 4,
              padding: "1px 4px",
            }}
          >
            BYE
          </span>
        )}
        {player.injuryStatus && (
          <span
            style={{
              font: "700 9px var(--font-body)",
              letterSpacing: "0.04em",
              color: "var(--accent-x)",
              border: "1px solid var(--accent-x)",
              borderRadius: 4,
              padding: "1px 4px",
            }}
          >
            {player.injuryStatus}
          </span>
        )}
        <button
          onClick={toggleNews}
          style={{ marginLeft: "auto", background: "none", border: "none", color: "var(--chalk-dim)", fontSize: 10, cursor: "pointer", padding: 0 }}
        >
          News {newsExpanded ? "▲" : "▼"}
        </button>
      </div>
      {newsExpanded && (
        <div style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 4 }}>
          {newsLoading && <span style={{ color: "var(--chalk-dim)", fontSize: 11 }}>Loading…</span>}
          {!newsLoading && news && news.length === 0 && (
            <span style={{ color: "var(--chalk-dim)", fontSize: 11 }}>No recent news.</span>
          )}
          {!newsLoading && news === null && <span style={{ color: "var(--chalk-dim)", fontSize: 11 }}>Couldn&apos;t load news.</span>}
          {!newsLoading &&
            news &&
            news.slice(0, 3).map((item, i) => (
              <p key={i} style={{ color: "var(--chalk-dim)", fontSize: 11, margin: 0 }}>
                {item.headline}
              </p>
            ))}
        </div>
      )}
      {engineSwap && onEngineSwap && (
        <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px dashed var(--wire)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ minWidth: 0, fontSize: 11, color: "var(--accent-o)" }}>▲ {engineSwap.reason}</div>
          <button
            onClick={onEngineSwap}
            disabled={phase !== "idle"}
            style={{ flexShrink: 0, background: "var(--accent-o)", border: "none", borderRadius: 999, color: "var(--board-deep)", fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer" }}
          >
            {locked ? "🔒 Upgrade" : phase === "busy" ? "Swapping…" : phase === "success" ? "✓ Swapped" : "Swap"}
          </button>
        </div>
      )}
      {!engineSwap && (
        <SuggestionAction
          suggestion={suggestion}
          phase={phase}
          locked={locked}
          onExecute={onExecute}
          verb="Swap"
          verbIng="Swapping"
          verbDone="Swapped"
        />
      )}
      {!engineSwap && needsHelp && freeAgentFallback && (
        <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px dashed var(--wire)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ minWidth: 0, fontSize: 11, color: "var(--accent-x)" }}>
            ⚠ No bench option — {freeAgentFallback.addName} is available as a free agent.
          </div>
          {onJumpToFreeAgents && (
            <button
              onClick={onJumpToFreeAgents}
              style={{ flexShrink: 0, background: "none", border: "none", color: "var(--chalk-dim)", fontSize: 11, textDecoration: "underline", cursor: "pointer", padding: 0 }}
            >
              Browse
            </button>
          )}
        </div>
      )}
    </RowShell>
  );
}

// A starter slot ESPN's own league settings say should be filled but has no
// player in it (see espnParse's emptyStarterSlots) — same card shell as a
// real roster row, just without a player to show, and "Add" phrasing
// instead of "Swap" since there's nothing being benched, only added.
function EmptySlotRow({
  position,
  suggestion,
  phase,
  locked,
  onExecute,
}: {
  position: string;
  suggestion: Suggestion | null;
  phase: "idle" | "busy" | "success";
  locked: boolean;
  onExecute?: () => void;
}) {
  return (
    <RowShell phase={phase}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <span style={{ color: "var(--chalk-dim)", fontSize: 13, fontWeight: 600, fontStyle: "italic" }}>Empty</span>
        <span style={{ color: "var(--chalk-dim)", fontSize: 11 }}>{position}</span>
      </div>
      <SuggestionAction
        suggestion={suggestion}
        phase={phase}
        locked={locked}
        onExecute={onExecute}
        verb="Add"
        verbIng="Adding"
        verbDone="Added"
      />
    </RowShell>
  );
}

function RowShell({ phase, children }: { phase: "idle" | "busy" | "success"; children: ReactNode }) {
  return (
    <div
      style={{
        border: `1px solid ${phase === "success" ? SUCCESS_COLOR : "var(--wire)"}`,
        borderRadius: "var(--radius)",
        background: "var(--board-raised)",
        padding: "9px 12px",
        opacity: phase === "busy" ? 0.6 : 1,
        transition: "border-color 200ms ease, opacity 150ms ease",
        // Plays once, right as a swap/fill actually lands (see
        // executeLineupItems — this is the same ~900ms window before the
        // page reload takes over). Kept to a self-contained pop on the row
        // that was actually clicked rather than an animation that follows
        // the player across sections: starters/bench are two separate
        // arrays rendered by two separate .map() calls, so the row that
        // was a starter and the row that becomes one are, structurally,
        // different elements in different lists — a true "slides from one
        // section to the other" animation needs FLIP-style position
        // tracking across that boundary, which isn't worth building for a
        // state that a hard reload replaces well under a second later.
        animation: phase === "success" ? "fourthAndLongPopIn 240ms ease" : undefined,
      }}
    >
      {children}
    </div>
  );
}

// ESPN's OWN lineup opinion (backendApi.ts's EspnRecommendation), shown
// separately from this project's own suggestions above rather than
// merged in — a genuinely different source, with its own real
// win-probability delta. Not auto-executed by the cron (see
// computeTeamDecisions.ts's own comment) — free to see, execute locks,
// same split as everything else here.
function EspnRecommendationCard({
  recommendation,
  phase,
  locked,
  onExecute,
}: {
  recommendation: EspnRecommendation;
  phase: "idle" | "busy" | "success";
  locked: boolean;
  onExecute: () => void;
}) {
  const pointsDelta = recommendation.newProjectedPoints - recommendation.currentProjectedPoints;
  return (
    <RowShell phase={phase}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ color: "var(--accent-o)", fontSize: 11 }}>
            +{pointsDelta.toFixed(1)} pts, win prob {(recommendation.currentWinPct * 100).toFixed(0)}% → {(recommendation.newWinPct * 100).toFixed(0)}%
          </div>
          {recommendation.items.map((item) => (
            <div key={item.espnPlayerId} style={{ color: "var(--chalk)", fontSize: 12, marginTop: 2 }}>
              {item.name}: {lineupSlotLabel(item.fromLineupSlotId)} → {lineupSlotLabel(item.toLineupSlotId)}
            </div>
          ))}
        </div>
        <button
          onClick={onExecute}
          disabled={phase !== "idle"}
          style={{
            flexShrink: 0,
            padding: "5px 10px",
            borderRadius: 6,
            border: locked ? "1px solid var(--wire)" : "none",
            background: locked ? "transparent" : phase === "success" ? SUCCESS_COLOR : "var(--accent-o)",
            color: locked ? "var(--chalk-dim)" : "var(--board)",
            font: "700 11px var(--font-body)",
            cursor: phase === "idle" ? "pointer" : "default",
            transition: "background 200ms ease, transform 200ms ease",
            transform: phase === "success" ? "scale(1.06)" : "scale(1)",
          }}
        >
          {locked ? "🔒 Upgrade" : phase === "busy" ? "Applying…" : phase === "success" ? "✓ Applied" : "Apply"}
        </button>
      </div>
    </RowShell>
  );
}

// Free for every connected ESPN league, same split as WaiverSuggestionRow
// below.
function IRSuggestionRow({
  suggestion,
  phase,
  locked,
  onExecute,
}: {
  suggestion: IRSuggestion;
  phase: "idle" | "busy" | "success";
  locked: boolean;
  onExecute: () => void;
}) {
  return (
    <RowShell phase={phase}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ color: "var(--chalk)", fontSize: 13, fontWeight: 600 }}>Move {suggestion.benchName} to IR</div>
          <div style={{ color: "var(--chalk-dim)", fontSize: 11, marginTop: 1 }}>{suggestion.reason}</div>
        </div>
        <button
          onClick={onExecute}
          disabled={phase !== "idle"}
          style={{
            flexShrink: 0,
            padding: "5px 10px",
            borderRadius: 6,
            border: locked ? "1px solid var(--wire)" : "none",
            background: locked ? "transparent" : phase === "success" ? SUCCESS_COLOR : "var(--accent-o)",
            color: locked ? "var(--chalk-dim)" : "var(--board)",
            font: "700 11px var(--font-body)",
            cursor: phase === "idle" ? "pointer" : "default",
            transition: "background 200ms ease, transform 200ms ease",
            transform: phase === "success" ? "scale(1.06)" : "scale(1)",
          }}
        >
          {locked ? "🔒 Upgrade" : phase === "busy" ? "Moving…" : phase === "success" ? "✓ Moved" : "Move to IR"}
        </button>
      </div>
    </RowShell>
  );
}

// Free for every connected ESPN league (see fetchWaiverSuggestions's own
// comment) — same free-to-see/paid-to-execute split as SuggestionAction's
// lineup swaps, just for the waiver-wire equivalent that had no proactive
// surface anywhere before this (FreeAgentBrowser only ever showed
// something once a user manually picked a position to browse).
function WaiverSuggestionRow({
  suggestion,
  phase,
  locked,
  isFaabLeague,
  onExecute,
}: {
  suggestion: WaiverSuggestion;
  phase: "idle" | "busy" | "success";
  locked: boolean;
  isFaabLeague: boolean;
  onExecute: (bidAmount: number | null) => void;
}) {
  const [bidValue, setBidValue] = useState("");
  return (
    <RowShell phase={phase}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ color: "var(--chalk)", fontSize: 13, fontWeight: 600 }}>
            ＋ {suggestion.addName} <span style={{ color: "var(--chalk-dim)", fontWeight: 400 }}>for</span> {suggestion.dropName}
          </div>
          <div style={{ color: "var(--chalk-dim)", fontSize: 11, marginTop: 1 }}>{suggestion.reason}</div>
        </div>
        {isFaabLeague && (
          <input
            type="number"
            min={0}
            placeholder="$"
            value={bidValue}
            onChange={(e) => setBidValue(e.target.value)}
            style={{ width: 42, borderRadius: 6, border: "1px solid var(--wire)", background: "transparent", color: "var(--chalk)", fontSize: 11, padding: "4px 6px" }}
          />
        )}
        <button
          onClick={() => onExecute(isFaabLeague ? Number(bidValue) || null : null)}
          disabled={phase !== "idle"}
          style={{
            flexShrink: 0,
            padding: "5px 10px",
            borderRadius: 6,
            border: locked ? "1px solid var(--wire)" : "none",
            background: locked ? "transparent" : phase === "success" ? SUCCESS_COLOR : "var(--accent-o)",
            color: locked ? "var(--chalk-dim)" : "var(--board)",
            font: "700 11px var(--font-body)",
            cursor: phase === "idle" ? "pointer" : "default",
            transition: "background 200ms ease, transform 200ms ease",
            transform: phase === "success" ? "scale(1.06)" : "scale(1)",
          }}
        >
          {locked ? "🔒 Upgrade" : phase === "busy" ? "Adding…" : phase === "success" ? "✓ Added" : "Add"}
        </button>
      </div>
    </RowShell>
  );
}

function PendingMoveRow({
  transaction,
  isFaabLeague,
  resolvePlayerName,
  phase,
  locked,
  onCancel,
  onUpdateBid,
}: {
  transaction: EspnPendingTransaction;
  isFaabLeague: boolean;
  resolvePlayerName: (espnPlayerId: number) => string;
  phase: "idle" | "busy" | "success";
  locked: boolean;
  onCancel: () => void;
  onUpdateBid: (bidAmount: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState("");

  return (
    <div
      style={{
        border: "1px solid var(--wire)",
        borderRadius: "var(--radius)",
        background: "var(--board-raised)",
        padding: "9px 12px",
      }}
    >
      {transaction.items.map((item, i) => (
        <div key={i} style={{ fontSize: 12.5, color: "var(--chalk)" }}>
          {item.type === "ADD" ? "＋ Add " : "− Drop "}
          {resolvePlayerName(item.espnPlayerId)}
        </div>
      ))}
      {isFaabLeague && transaction.bidAmount !== null && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
          <span style={{ fontSize: 11, color: "var(--chalk-dim)" }}>Bid: ${transaction.bidAmount}</span>
          {!editing ? (
            <button
              onClick={() => {
                setEditValue(String(transaction.bidAmount));
                setEditing(true);
              }}
              disabled={phase !== "idle"}
              style={{ background: "none", border: "none", color: "var(--accent-o)", fontSize: 11, fontWeight: 600, textDecoration: "underline", cursor: "pointer", padding: 0 }}
            >
              {locked ? "🔒 Upgrade" : "Change bid"}
            </button>
          ) : (
            <>
              <input
                type="number"
                min={0}
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                style={{ width: 42, borderRadius: 6, border: "1px solid var(--wire)", background: "transparent", color: "var(--chalk)", fontSize: 11, padding: "3px 6px" }}
              />
              <button
                onClick={() => {
                  const amount = Number(editValue);
                  if (Number.isFinite(amount) && amount >= 0) onUpdateBid(amount);
                  setEditing(false);
                }}
                disabled={phase !== "idle"}
                style={{ background: "none", border: "none", color: "var(--accent-o)", fontSize: 11, fontWeight: 600, textDecoration: "underline", cursor: "pointer", padding: 0 }}
              >
                Save
              </button>
              <button
                onClick={() => setEditing(false)}
                style={{ background: "none", border: "none", color: "var(--chalk-dim)", fontSize: 11, textDecoration: "underline", cursor: "pointer", padding: 0 }}
              >
                Cancel
              </button>
            </>
          )}
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 4 }}>
        <span style={{ fontSize: 11, color: "var(--chalk-dim)" }}>Processes {formatProcessDate(transaction.processDate)}</span>
        <button
          onClick={onCancel}
          disabled={phase !== "idle"}
          style={{ flexShrink: 0, background: "none", border: "none", color: "var(--accent-x)", fontSize: 11, fontWeight: 600, textDecoration: "underline", cursor: "pointer", padding: 0 }}
        >
          {locked ? "🔒 Upgrade" : phase === "busy" ? "Working…" : phase === "success" ? "✓ Done" : "Cancel"}
        </button>
      </div>
    </div>
  );
}

function SuggestionAction({
  suggestion,
  phase,
  locked,
  onExecute,
  verb,
  verbIng,
  verbDone,
}: {
  suggestion?: Suggestion | null;
  phase: "idle" | "busy" | "success";
  locked: boolean;
  onExecute?: () => void;
  verb: string;
  verbIng: string;
  verbDone: string;
}) {
  if (!suggestion) return null;
  return (
    <div
      style={{
        marginTop: 8,
        paddingTop: 8,
        borderTop: "1px dashed var(--wire)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 11, color: "var(--accent-o)" }}>
          ▲ {suggestion.label}: {suggestion.name} (#{suggestion.rank})
        </div>
      </div>
      {onExecute && (
        // Clicking always fires onExecute even when locked — the redirect
        // to /extension/upgrade lives in executeLineupItems itself (see
        // SyncedRosterPlan's re-check comment there), so this button only
        // ever needs to set correct expectations before the click, not
        // branch its own behavior.
        <button
          onClick={onExecute}
          disabled={phase !== "idle"}
          style={{
            flexShrink: 0,
            padding: "5px 10px",
            borderRadius: 6,
            border: locked ? "1px solid var(--wire)" : "none",
            background: locked ? "transparent" : phase === "success" ? SUCCESS_COLOR : "var(--accent-o)",
            color: locked ? "var(--chalk-dim)" : "var(--board)",
            font: "700 11px var(--font-body)",
            cursor: phase === "idle" ? "pointer" : "default",
            transition: "background 200ms ease, transform 200ms ease",
            transform: phase === "success" ? "scale(1.06)" : "scale(1)",
          }}
        >
          {locked ? "🔒 Upgrade" : phase === "busy" ? `${verbIng}…` : phase === "success" ? `✓ ${verbDone}` : verb}
        </button>
      )}
    </div>
  );
}

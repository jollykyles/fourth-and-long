import { useEffect, useState } from "react";
import { callBackground } from "@/lib/messages";
import { withTimeout } from "@/lib/withTimeout";
import { parseEspnRoster, isStarterSlot, type EspnParsedRoster, type EmptyStarterSlot, type EspnPendingTransaction } from "@/lib/espnParse";
import type { RosterFlagResult } from "@/lib/backendApi";

export interface ViewingOtherTeam {
  teamName: string | null;
}

export interface SyncedRosterPlayer {
  espnPlayerId: number;
  sleeperPlayerId: string | null;
  name: string | null;
  position: string | null;
  team: string | null;
  isCloseCall: boolean;
  isStarter: boolean;
  injuryStatus: string | null;
  lineupSlotId: number;
}

interface EspnRosterState {
  players: SyncedRosterPlayer[] | null;
  season: string | null;
  seasonType: string | null;
  week: number | null;
  error: string | null;
  // League-write context: ESPN's own frontend sends these as part of every
  // roster-transaction body (see lib/espnWrite.ts). Both come straight off
  // the same intercepted mRoster/mTeam response already being parsed here —
  // scoringPeriodId is a top-level field on it, and memberId is the current
  // team's owners[0] — so no new network call or cookie access is needed to
  // get them.
  scoringPeriodId: number | null;
  // ESPN's own season for whatever roster is actually on screen — distinct
  // from `season` above, which is OUR backend's signals-coverage season
  // (from roster-flags) and can legitimately differ, e.g. viewing a past
  // season's team. Any write transaction (see SyncedRosterPlan.tsx) must
  // target this one, not `season` or a hardcoded current year.
  espnSeasonId: string | null;
  memberId: string | null;
  // Starter slots (single-position only — see espnParse's
  // SINGLE_POSITION_LINEUP_SLOTS) that league settings say should be filled
  // but have no player in them. ESPN has no "empty slot" entry to observe —
  // this is expected count vs. occupied count, computed once at parse time.
  emptyStarterSlots: EmptyStarterSlot[];
  // Off the same intercepted response too (settings.name) — needed to give
  // the Auto-Pilot consent screen (app/(app)/extension/autopilot-connect on
  // the web app) a human-readable name for the league it's about to
  // connect, since it only otherwise has ESPN's numeric ids.
  leagueName: string | null;
  // Same source, team.name — used for the proactive "Connect team X?"
  // prompt (Sidebar.tsx), which is specifically about this team, not the
  // league as a whole.
  teamName: string | null;
  // Set when the URL's teamId resolves to a real team in this league that
  // isn't the signed-in user's own (confirmed via SWID — see
  // espnParse.ts's parseEspnRoster) — e.g. clicking into a leaguemate's
  // roster to scout them. players/etc. stay null in this case; nothing
  // downstream should ever render suggestions or the write UI against
  // someone else's team.
  viewingOtherTeam: ViewingOtherTeam | null;
  // Rotating waiver priority (1 = first) and any transactions still
  // queued for later processing — both confirmed present directly on the
  // team object in the same intercepted response, no new fetch needed.
  // See espnParse.ts's EspnPendingTransaction for why processDate matters:
  // a submitted waiver claim doesn't change the roster until it actually
  // processes, sometimes days later.
  waiverRank: number | null;
  pendingTransactions: EspnPendingTransaction[];
  // League team count and FAAB-vs-rotating-priority flag — both off the
  // same intercepted response, see espnParse.ts's EspnParsedRoster. Lets
  // the free-agent advisory scale "good priority" to this league's actual
  // size and stay silent entirely in a FAAB league it doesn't apply to.
  leagueSize: number | null;
  isFaabLeague: boolean;
}

// Lives at the Sidebar level, called once, NOT inside a per-tab section —
// a real bug that shipped in the first version of the unified sidebar: this
// fetch depends on catching a one-time postMessage relayed from ESPN's own
// page code when it happens to issue its mRoster XHR (see
// espn-interceptor.content.ts). ESPN doesn't re-issue that fetch just
// because our sidebar switched tabs. Mounting this hook inside the Roster
// tab's own component meant switching away and back destroyed the
// listener and the data it had already caught, then waited 8s for a
// network event that was never coming again, and surfaced that as
// "couldn't find your roster data" — confusing, since the data WAS found,
// moments earlier. Owning this state above the tab switch (in Sidebar,
// which stays mounted for the life of the page) fixes that: the roster is
// fetched once per teamId and survives switching tabs.
export function useEspnRoster(
  teamId: number | null
): EspnRosterState & { applyLineupSwap: (updates: Array<{ espnPlayerId: number; lineupSlotId: number }>) => void } {
  const [players, setPlayers] = useState<SyncedRosterPlayer[] | null>(null);
  const [season, setSeason] = useState<string | null>(null);
  const [seasonType, setSeasonType] = useState<string | null>(null);
  const [week, setWeek] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scoringPeriodId, setScoringPeriodId] = useState<number | null>(null);
  const [espnSeasonId, setEspnSeasonId] = useState<string | null>(null);
  const [memberId, setMemberId] = useState<string | null>(null);
  const [emptyStarterSlots, setEmptyStarterSlots] = useState<EmptyStarterSlot[]>([]);
  const [leagueName, setLeagueName] = useState<string | null>(null);
  const [teamName, setTeamName] = useState<string | null>(null);
  const [viewingOtherTeam, setViewingOtherTeam] = useState<ViewingOtherTeam | null>(null);
  const [waiverRank, setWaiverRank] = useState<number | null>(null);
  const [pendingTransactions, setPendingTransactions] = useState<EspnPendingTransaction[]>([]);
  const [leagueSize, setLeagueSize] = useState<number | null>(null);
  const [isFaabLeague, setIsFaabLeague] = useState(true);

  useEffect(() => {
    setPlayers(null);
    setError(null);
    setSeason(null);
    setSeasonType(null);
    setWeek(null);
    setScoringPeriodId(null);
    setEspnSeasonId(null);
    setMemberId(null);
    setEmptyStarterSlots([]);
    setLeagueName(null);
    setTeamName(null);
    setViewingOtherTeam(null);
    setWaiverRank(null);
    setPendingTransactions([]);
    setLeagueSize(null);
    setIsFaabLeague(true);
    if (!teamId) return;
    const resolvedTeamId = teamId;

    // Gates the initial loading-timeout/error only — does NOT stop
    // resolveFlags from running again later. espn-interceptor.content.ts
    // now polls ESPN's read endpoint on an interval (plus on tab-focus), so
    // more espn-roster messages keep arriving for the life of the page, not
    // just the one from the page's own initial load. Each one re-runs this
    // in full and replaces state — simplest way to guarantee what's shown
    // reflects whatever ESPN's own UI would show, including changes made
    // directly on ESPN rather than through this extension.
    //
    // 15s, not the original 8s: confirmed via a real repro that 8s was too
    // tight specifically right after ConnectTeamPrompt.tsx's post-connect
    // location.reload() — a full page reload (not a same-page tab switch)
    // has to re-attach this content script AND wait for ESPN's own SPA to
    // boot and fire its mRoster fetch before this hook ever gets a message
    // to catch, and that easily exceeded 8s on a real run, showing a hard
    // "couldn't find your roster" error moments before the real data
    // arrived on its own. No real downside to waiting longer: RosterSection.tsx
    // already shows a plain, calm "Loading…" for the whole error===null &&
    // players===null window, not a spinner-adjacent guess — extending the
    // window just means that stays up a bit longer instead of escalating
    // to a scary, self-resolving error.
    let hasLoadedOnce = false;
    const timeout = setTimeout(() => {
      if (!hasLoadedOnce) {
        setError("Couldn't find your roster data. Try refreshing this page (Team → Roster).");
      }
    }, 15000);

    async function resolveFlags(roster: EspnParsedRoster) {
      const isFirstLoad = !hasLoadedOnce;
      hasLoadedOnce = true;
      if (isFirstLoad) clearTimeout(timeout);
      try {
        const flags = await withTimeout(
          callBackground<{
            results: RosterFlagResult[];
            signalsSeason: string | null;
            signalsWeek: number | null;
            signalsSeasonType: string | null;
          }>({
            type: "backend:rosterFlags",
            players: roster.players.map((p) => ({ name: p.name, team: p.team, position: p.position })),
          }),
          10000,
          "Couldn't reach 4th & Long's servers."
        );
        // roster-flags returns one result per input player, same order —
        // zipping by index attaches isStarter/injuryStatus/espnPlayerId/
        // lineupSlotId (which ESPN already told us, no matching needed)
        // onto each real match without the backend needing to know about
        // any of those fields.
        //
        // name/position/team deliberately come from `roster.players[i]`
        // (the real ESPN data WE sent as this same result's own input),
        // never from `r` — the backend's name/position/team are only ever
        // its own player cache's copy, present when it successfully
        // resolved a sleeperPlayerId and null whenever it couldn't (an
        // unmatched rookie, a name it doesn't recognize, any matching
        // failure at all). A real bug this fixes: that null previously
        // overwrote the perfectly good name ESPN already gave us, blanking
        // the whole row instead of just leaving sleeperPlayerId/
        // isCloseCall (the only fields that actually depend on a
        // successful match) unset.
        const merged: SyncedRosterPlayer[] = flags.results.map((r, i) => ({
          sleeperPlayerId: r.sleeperPlayerId,
          isCloseCall: r.isCloseCall,
          name: roster.players[i]?.name ?? r.name,
          position: roster.players[i]?.position ?? r.position,
          team: roster.players[i]?.team ?? r.team,
          isStarter: roster.players[i]?.isStarter ?? false,
          injuryStatus: roster.players[i]?.injuryStatus ?? null,
          espnPlayerId: roster.players[i]?.espnPlayerId ?? -1,
          lineupSlotId: roster.players[i]?.lineupSlotId ?? -1,
        }));
        setPlayers(merged);
        setSeason(flags.signalsSeason);
        setSeasonType(flags.signalsSeasonType);
        setWeek(flags.signalsWeek);
        setScoringPeriodId(roster.scoringPeriodId);
        setEspnSeasonId(roster.espnSeasonId);
        setMemberId(roster.memberId);
        setEmptyStarterSlots(roster.emptyStarterSlots);
        setLeagueName(roster.leagueName);
        setTeamName(roster.teamName);
        setViewingOtherTeam(null);
        setWaiverRank(roster.waiverRank);
        setPendingTransactions(roster.pendingTransactions);
        setLeagueSize(roster.leagueSize);
        setIsFaabLeague(roster.isFaabLeague);
        if (isFirstLoad) setError(null);
      } catch (err) {
        // A background poll failing shouldn't clobber an already-working
        // display with an error banner — only the first load's failure is
        // actionable to the user (they have nothing to look at otherwise).
        if (isFirstLoad) setError(err instanceof Error ? err.message : "Something went wrong.");
      }
    }

    function onMessage(event: MessageEvent) {
      if (event.source !== window) return;
      if (event.data?.source !== "fourth-and-long" || event.data?.type !== "espn-roster") return;
      const mySwid: string | null = event.data.mySwid ?? null;
      const parsed = parseEspnRoster(event.data.data, resolvedTeamId, mySwid);

      if (parsed.kind === "not-found") return; // not this team's data — ignore, keep waiting

      if (parsed.kind === "other-team") {
        // A definitive, valid resolution — not a failure to keep waiting
        // on, so this also clears the loading timeout the same way a
        // successful own-team resolution does.
        hasLoadedOnce = true;
        clearTimeout(timeout);
        setPlayers(null);
        setError(null);
        setViewingOtherTeam({ teamName: parsed.teamName });
        return;
      }

      resolveFlags(parsed.roster);
    }

    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timeout);
    };
  }, [teamId]);

  // Optimistic post-write update: ESPN's own SPA doesn't re-issue the
  // mRoster fetch just because a transaction succeeded (same reason
  // switching tabs doesn't re-trigger it — see the hook-level comment
  // above), so there's no second intercepted payload coming to refresh
  // from. Applying the transaction response's own per-player
  // toLineupSlotId locally is more trustworthy than assuming the swap
  // landed exactly as requested — it reflects what ESPN actually executed.
  function applyLineupSwap(updates: Array<{ espnPlayerId: number; lineupSlotId: number }>) {
    setPlayers((prev) => {
      if (!prev) return prev;
      const updateMap = new Map(updates.map((u) => [u.espnPlayerId, u.lineupSlotId]));
      return prev.map((p) => {
        const newSlotId = updateMap.get(p.espnPlayerId);
        if (newSlotId === undefined) return p;
        return { ...p, lineupSlotId: newSlotId, isStarter: isStarterSlot(newSlotId) };
      });
    });
  }

  return {
    players,
    season,
    seasonType,
    week,
    error,
    scoringPeriodId,
    espnSeasonId,
    memberId,
    emptyStarterSlots,
    leagueName,
    teamName,
    viewingOtherTeam,
    waiverRank,
    pendingTransactions,
    leagueSize,
    isFaabLeague,
    applyLineupSwap,
  };
}

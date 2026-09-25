// Parses ESPN's real intercepted mRoster/mTeam response — confirmed against
// a real authenticated session's actual response (see project notes): host,
// view params, and every field path here match what was actually observed,
// not assumed. Mirrors the web app's lib/espn/client.ts + lib/espn/proTeams.ts,
// reimplemented standalone since the extension is a separate build.

const POSITION_MAP: Record<number, string> = { 1: "QB", 2: "RB", 3: "WR", 4: "TE", 5: "K", 16: "D/ST" };

const PRO_TEAM_ID_TO_ABBR: Record<number, string> = {
  0: "FA", 1: "ATL", 2: "BUF", 3: "CHI", 4: "CIN", 5: "CLE", 6: "DAL", 7: "DEN", 8: "DET", 9: "GB",
  10: "TEN", 11: "IND", 12: "KC", 13: "LV", 14: "LAR", 15: "MIA", 16: "MIN", 17: "NE", 18: "NO",
  19: "NYG", 20: "NYJ", 21: "PHI", 22: "ARI", 23: "PIT", 24: "LAC", 25: "SF", 26: "SEA", 27: "TB",
  28: "WSH", 29: "CAR", 30: "JAX", 33: "BAL", 34: "HOU",
};
const ESPN_TO_SLEEPER_ABBR: Record<string, string> = { WSH: "WAS" };

function proTeamIdToAbbr(id: number): string | null {
  const abbr = PRO_TEAM_ID_TO_ABBR[id];
  if (!abbr || abbr === "FA") return null;
  return ESPN_TO_SLEEPER_ABBR[abbr] ?? abbr;
}

const BENCH_SLOT_IDS = new Set([20, 21]);

// Exported so a post-write optimistic update (see useEspnRoster's
// applyLineupSwap) can re-derive isStarter from a new lineupSlotId the same
// way the initial parse does, instead of duplicating this set.
export function isStarterSlot(lineupSlotId: number): boolean {
  return !BENCH_SLOT_IDS.has(lineupSlotId);
}

// lineupSlotId, NOT defaultPositionId — a completely different id space
// from POSITION_MAP above despite overlapping numbers (defaultPositionId 4
// is TE; lineupSlotId 4 is WR). Confirmed against a real league's
// settings.rosterSettings.lineupSlotCounts. FLEX (23) is deliberately
// excluded — it accepts RB/WR/TE, so "is FLEX empty" can't be checked
// against a single position the same way; same conservative scoping as
// findSuggestion's same-position-only rule in SyncedRosterPlan.tsx.
const SINGLE_POSITION_LINEUP_SLOTS: Record<number, string> = { 0: "QB", 2: "RB", 4: "WR", 6: "TE", 16: "D/ST", 17: "K" };
const FLEX_SLOT_ID = 23;

// Same slot-id space as SINGLE_POSITION_LINEUP_SLOTS, now with FLEX (23)
// included — that map deliberately excludes it (a swap suggestion into
// FLEX can't verify same-position legality the way a same-position swap
// can), but filtering the free-agent pool by FLEX has no such ambiguity:
// ESPN's own filter (X-Fantasy-Filter's filterSlotIds) accepts it directly
// and returns exactly the RB/WR/TE-eligible pool, confirmed against a real
// captured request. Ordered for the position-picker UI in
// SyncedRosterPlan.tsx.
export const FREE_AGENT_POSITIONS: Array<{ slotId: number; label: string }> = [
  { slotId: 0, label: "QB" },
  { slotId: 2, label: "RB" },
  { slotId: 4, label: "WR" },
  { slotId: 6, label: "TE" },
  { slotId: 23, label: "FLEX" },
  { slotId: 16, label: "D/ST" },
  { slotId: 17, label: "K" },
];

export interface EmptyStarterSlot {
  lineupSlotId: number;
  position: string;
}

export interface EspnParsedPlayer {
  espnPlayerId: number;
  name: string;
  position: string;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
  lineupSlotId: number;
}

interface EspnRosterResponse {
  scoringPeriodId: number;
  seasonId: number;
  settings?: {
    name?: string;
    size?: number;
    rosterSettings?: {
      lineupSlotCounts?: Record<string, number>;
    };
    // Confirmed present alongside rosterSettings in the same real capture —
    // isUsingAcquisitionBudget distinguishes a FAAB league (bid-amount
    // waivers) from this project's only-confirmed case, rotating priority
    // (acquisitionType "WAIVERS_TRADITIONAL"). Needed so waiver-priority
    // advisory logic (see SyncedRosterPlan/FreeAgentBrowser) never shows
    // rotating-priority reasoning to a league it doesn't apply to.
    acquisitionSettings?: {
      isUsingAcquisitionBudget?: boolean;
    };
  };
  teams: Array<{
    id: number;
    name: string;
    owners?: string[];
    waiverRank?: number;
    // Confirmed present per-team (not just at the response's top level,
    // which looked plausibly league-wide rather than reliably scoped to
    // just this team — team.pendingTransactions was checked directly
    // against multiple teams in a real capture and came back populated
    // only for the team that actually had claims in, null for the rest,
    // so this is the one actually safe to trust here).
    pendingTransactions?: Array<{
      id: string;
      status: string;
      // Confirmed live, 2026-09-24: not always present — a pending
      // transaction ESPN hasn't scheduled a process time for yet sends
      // this as null/missing rather than a real epoch-ms number. See
      // lib/espn/client.ts's identical field on the web app side for the
      // real production crash this caused before being null-guarded.
      processDate: number | null;
      items: Array<{ playerId: number; type: string }>;
      // Confirmed against a real captured pending FAAB claim (bidAmount: 5)
      // — see lib/espn/client.ts's identical field on the web app side.
      bidAmount?: number;
    }>;
    roster?: {
      entries: Array<{
        playerId: number;
        lineupSlotId: number;
        playerPoolEntry: {
          player: {
            fullName: string;
            defaultPositionId: number;
            proTeamId: number;
            injuryStatus?: string;
          };
        };
      }>;
    };
  }>;
}

export interface EspnPendingTransaction {
  id: string;
  status: string;
  processDate: string | null; // ISO — converted from ESPN's epoch-ms at parse time; null when ESPN hasn't scheduled one yet
  items: Array<{ espnPlayerId: number; type: string }>;
  // Only meaningful in a FAAB league — null (not 0) when ESPN doesn't send
  // the field at all.
  bidAmount: number | null;
}

export interface EspnParsedRoster {
  players: EspnParsedPlayer[];
  scoringPeriodId: number;
  // ESPN's own season for the roster actually being viewed — distinct from
  // (and not to be confused with) useEspnRoster's separate `season` field,
  // which is OUR backend's signals-coverage season, not ESPN's. A write
  // transaction targeting a viewed-but-not-current season must use this
  // one; a real bug (fixed alongside espn-interceptor.content.ts's poll
  // season fix) came from a hardcoded current-calendar-year assumption
  // standing in for this.
  espnSeasonId: string;
  memberId: string | null;
  emptyStarterSlots: EmptyStarterSlot[];
  leagueName: string | null;
  teamName: string | null;
  // Rotating waiver priority, 1 = first — confirmed present directly on
  // the team object (team.waiverRank), same response already being
  // parsed. Only meaningful when isFaabLeague is false; a FAAB league uses
  // bid amounts instead, not modeled here yet.
  waiverRank: number | null;
  pendingTransactions: EspnPendingTransaction[];
  // Team count — settings.size, confirmed present in a real capture (a
  // plain number, not nested). Used to scale "is this good waiver
  // priority" relative to actual league size instead of an arbitrary
  // absolute cutoff (e.g. rank #3 means very different things in a
  // 6-team vs. 14-team league).
  leagueSize: number | null;
  // True when this league uses FAAB bidding instead of rotating waiver
  // priority (settings.acquisitionSettings.isUsingAcquisitionBudget).
  // Defaults to true (fails closed) when the field is missing, so
  // priority-cost advisory never fires on a guess — same fails-closed
  // precedent as mySwid/viewingOtherTeam above.
  isFaabLeague: boolean;
}

// ESPN's URL puts whatever team you're currently LOOKING at in ?teamId=,
// which is not necessarily your own — a real bug this shape exists to fix:
// clicking into a leaguemate's roster page (completely normal, e.g.
// scouting an opponent) previously rendered as if that team were the
// user's own, suggestions and all. "other-team" carries the name so the
// caller can show a specific, non-alarming "you're viewing X's roster"
// message instead of either silently misattributing it or showing a
// generic error.
export type ParsedRosterResult =
  | { kind: "own-team"; roster: EspnParsedRoster }
  | { kind: "other-team"; teamName: string | null }
  | { kind: "not-found" };

export function parseEspnRoster(data: EspnRosterResponse, teamId: number, mySwid: string | null): ParsedRosterResult {
  const team = data.teams?.find((t) => t.id === teamId);
  if (!team?.roster) return { kind: "not-found" };

  const owners = team.owners ?? [];
  // mySwid === null (the SWID cookie couldn't be read) is treated the same
  // as a confirmed mismatch, not "assume it's mine" — fails closed given
  // what's gated on this: suggestions and the write UI. See
  // espn-interceptor.content.ts's getMySwid for where this comes from.
  if (mySwid === null || !owners.includes(mySwid)) {
    return { kind: "other-team", teamName: team.name ?? null };
  }

  const players = team.roster.entries.map((entry) => {
    const player = entry.playerPoolEntry.player;
    const status = player.injuryStatus;
    return {
      espnPlayerId: entry.playerId,
      name: player.fullName,
      position: POSITION_MAP[player.defaultPositionId] ?? `POS_${player.defaultPositionId}`,
      team: proTeamIdToAbbr(player.proTeamId),
      injuryStatus: status && status !== "ACTIVE" ? status : null,
      isStarter: !BENCH_SLOT_IDS.has(entry.lineupSlotId),
      lineupSlotId: entry.lineupSlotId,
    };
  });

  // A truly empty starter slot has no roster entry at all to be missing
  // from — ESPN doesn't emit a placeholder for it — so the only way to
  // notice one is expected count (league settings) vs. occupied count
  // (entries actually at that lineupSlotId) coming out unequal.
  const lineupSlotCounts = data.settings?.rosterSettings?.lineupSlotCounts ?? {};
  const emptyStarterSlots: EmptyStarterSlot[] = [];
  for (const [slotIdStr, position] of Object.entries(SINGLE_POSITION_LINEUP_SLOTS)) {
    const slotId = Number(slotIdStr);
    const expected = lineupSlotCounts[slotIdStr] ?? 0;
    const occupied = team.roster.entries.filter((e) => e.lineupSlotId === slotId).length;
    for (let i = occupied; i < expected; i++) {
      emptyStarterSlots.push({ lineupSlotId: slotId, position });
    }
  }
  // FLEX excluded above (same reasoning as SINGLE_POSITION_LINEUP_SLOTS'
  // own comment) — same expected-vs-occupied detection, kept separate since
  // its "position" is a fixed label rather than a lookup.
  {
    const expected = lineupSlotCounts[String(FLEX_SLOT_ID)] ?? 0;
    const occupied = team.roster.entries.filter((e) => e.lineupSlotId === FLEX_SLOT_ID).length;
    for (let i = occupied; i < expected; i++) {
      emptyStarterSlots.push({ lineupSlotId: FLEX_SLOT_ID, position: "FLEX" });
    }
  }

  const pendingTransactions: EspnPendingTransaction[] = (team.pendingTransactions ?? []).map((t) => ({
    id: t.id,
    status: t.status,
    processDate: t.processDate ? new Date(t.processDate).toISOString() : null,
    items: t.items.map((i) => ({ espnPlayerId: i.playerId, type: i.type })),
    bidAmount: t.bidAmount ?? null,
  }));

  return {
    kind: "own-team",
    roster: {
      players,
      scoringPeriodId: data.scoringPeriodId,
      espnSeasonId: String(data.seasonId),
      // mySwid itself, not owners[0] — confirmed above to be a member of
      // this team's owners, and it's precisely "my own id" rather than
      // "this team's first listed owner" (which could differ on a
      // multi-manager team).
      memberId: mySwid,
      emptyStarterSlots,
      leagueName: data.settings?.name ?? null,
      teamName: team.name ?? null,
      waiverRank: team.waiverRank ?? null,
      pendingTransactions,
      leagueSize: data.settings?.size ?? null,
      isFaabLeague: data.settings?.acquisitionSettings?.isUsingAcquisitionBudget ?? true,
    },
  };
}

export interface EspnFreeAgent {
  espnPlayerId: number;
  name: string;
  position: string;
  team: string | null;
  injuryStatus: string | null;
  percentOwned: number;
  // ESPN's own kona_player_info status ("FREEAGENT" or "WAIVERS" in every
  // capture seen so far) — a genuinely uncontested player and one actually
  // restricted by the league's waiver rules need two different transaction
  // `type`s to add (see espnWrite.ts's EspnTransactionItem/Body and
  // SyncedRosterPlan.tsx's handleAddDrop). Confirmed via a real captured
  // successful add: sending the wrong type gets ESPN's transaction
  // endpoint to reject it outright ("<player> is not on waivers").
  status: string;
}

// kona_player_info's response shape, confirmed against a real captured
// request/response pair (position-filtered free-agent browse). Sibling to
// EspnRosterResponse above — a completely different top-level shape (no
// teams[], a flat players[] instead), since this is ESPN's player-search
// view, not a roster view.
interface EspnFreeAgentResponse {
  players: Array<{
    onTeamId: number;
    status: string;
    player: {
      id: number;
      fullName: string;
      defaultPositionId: number;
      proTeamId: number;
      injuryStatus?: string;
      ownership?: { percentOwned?: number };
    };
  }>;
}

// onTeamId === 0 is filtered again here even though the request's
// X-Fantasy-Filter (filterStatus: FREEAGENT/WAIVERS) already scopes to
// available players server-side — a local guard against trusting that
// filter alone, not a sign it's expected to ever fire.
export function parseEspnFreeAgents(data: EspnFreeAgentResponse): EspnFreeAgent[] {
  return (data.players ?? [])
    .filter((p) => p.onTeamId === 0)
    .map((p) => {
      const player = p.player;
      const injuryStatus = player.injuryStatus;
      return {
        espnPlayerId: player.id,
        name: player.fullName,
        position: POSITION_MAP[player.defaultPositionId] ?? `POS_${player.defaultPositionId}`,
        team: proTeamIdToAbbr(player.proTeamId),
        injuryStatus: injuryStatus && injuryStatus !== "ACTIVE" ? injuryStatus : null,
        percentOwned: player.ownership?.percentOwned ?? 0,
        status: p.status,
      };
    });
}

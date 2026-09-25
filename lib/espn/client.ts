// ESPN has no official fantasy API. This targets the same reverse-engineered
// endpoint the community's espn-api project relies on — unofficial, could
// change without notice. Verified against a real league's live 2025-season
// response (see project notes): host, cookie handling, and the roster field
// paths below are all confirmed against actual data, not just assumed.
//
// Two things that differed from the commonly-referenced docs:
//  1. The real API host is lm-api-reads.fantasy.espn.com, NOT fantasy.espn.com
//     — the latter just 302s to the general site for any API-shaped request.
//  2. Team display name is a single `name` field, not split `location`/`nickname`
//     (that split is from an older API version).

import { espnProTeamIdToSleeperAbbr } from "@/lib/espn/proTeams";

const BASE_URL = "https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl";

export interface EspnAuth {
  espnS2: string;
  swid: string;
}

// ESPN's fixed defaultPositionId values. Corrected against real roster data —
// the first pass here had QB/WR/TE/K wrong (only RB and D/ST happened to be
// right) until verified against an actual team (Ja'Marr Chase, Hunter Henry,
// Jordan Love, Jason Myers all confirmed their real positions against this).
export const POSITION_MAP: Record<number, string> = {
  1: "QB",
  2: "RB",
  3: "WR",
  4: "TE",
  5: "K",
  16: "D/ST",
};

// Confirmed via a real captured mRoster response: `stats` carries one entry
// per (statSourceId, scoringPeriodId, seasonId) combination this player has
// data for — season totals, prior-season totals, AND this week's real ESPN
// projection all mixed into the same flat array, distinguished only by
// these three fields. statSourceId 1 = ESPN's own projection, 0 = actual
// results — this codebase never guessed at that mapping, it's read
// directly off a live response where source 1 rows carried a
// current/future scoringPeriodId with realistic-looking projected fantasy
// totals and source 0 rows carried already-played weeks.
interface EspnPlayerStatEntry {
  statSourceId: number;
  scoringPeriodId: number;
  seasonId: number;
  appliedTotal?: number;
  appliedTotalCeiling?: number;
  // Confirmed via a real captured mRoster response taken the moment a
  // player's team was on a bye: ESPN still emits a statSourceId:1 entry
  // for the current scoringPeriodId, but with `stats: {}` and
  // `appliedTotal: 0` — completely empty, not just a low number. A real
  // (even bad) projection always carries populated stats/appliedStats
  // keys, so an empty object here is the actual signal ESPN's own site
  // uses to render "*BYE*", not a guessed proxy.
  stats?: Record<string, number>;
}

interface EspnPlayer {
  fullName: string;
  defaultPositionId: number;
  proTeamId: number;
  injuryStatus?: string; // "ACTIVE" | "QUESTIONABLE" | "DOUBTFUL" | "OUT" | "INJURY_RESERVE"
  stats?: EspnPlayerStatEntry[];
  // Real prose ESPN writes per player (season-long outlook, not a weekly
  // update) — confirmed present on a real captured roster response.
  seasonOutlook?: string;
  // false for a small set of elite/highly-owned players a league won't
  // let anyone drop (ESPN's own "Undroppable" list) — confirmed present
  // on this same roster response, same field ESPN's own undroppable-list
  // page reads. Attempting to drop one of these would just get rejected;
  // this lets the waiver decision engine avoid ever proposing it.
  droppable?: boolean;
}

// Picks this week's ESPN-projected fantasy points out of the stats array
// above. Returns null rather than 0 when absent (no projection yet, e.g.
// very early preseason) — a missing projection and "projected to score
// zero" are different things, callers need to tell them apart rather than
// silently treating an absence as a real (bad) projection.
function extractProjectedPoints(player: EspnPlayer, seasonYear: number, scoringPeriodId: number): number | null {
  const entry = player.stats?.find(
    (s) => s.statSourceId === 1 && s.seasonId === seasonYear && s.scoringPeriodId === scoringPeriodId
  );
  if (!entry || isByeWeekStatEntry(entry)) return null;
  return entry?.appliedTotal ?? null;
}

// See EspnPlayerStatEntry's `stats` comment — an empty stats object on the
// current week's projection entry is the real bye-week signal, not a
// guessed heuristic.
function isByeWeekStatEntry(entry: EspnPlayerStatEntry): boolean {
  return !entry.stats || Object.keys(entry.stats).length === 0;
}

function isPlayerOnBye(player: EspnPlayer, seasonYear: number, scoringPeriodId: number): boolean {
  const entry = player.stats?.find(
    (s) => s.statSourceId === 1 && s.seasonId === seasonYear && s.scoringPeriodId === scoringPeriodId
  );
  return entry !== undefined && isByeWeekStatEntry(entry);
}

interface EspnRosterEntry {
  playerId: number;
  // lineupLocked sits on playerPoolEntry itself, a sibling of `player`, not
  // nested inside it — confirmed directly against a real captured roster
  // response (every entry there carried it at this exact path). True once
  // that player's NFL game has kicked off; ESPN rejects any lineup move
  // touching a locked player outright.
  playerPoolEntry: { player: EspnPlayer; lineupLocked?: boolean };
  lineupSlotId: number;
}

interface EspnTeam {
  id: number;
  name: string;
  // Confirmed against a real mTeam capture — a real image URL even for a
  // team that never uploaded a custom logo (ESPN assigns one of its own
  // default_logos SVGs). Always present, not optional in practice, but
  // typed as such since nothing here has verified it can never be absent.
  logo?: string;
  roster?: { entries: EspnRosterEntry[] };
  waiverRank?: number;
  // Per-team field, NOT the response's top-level field of the same name —
  // confirmed directly against a real capture that only this one is
  // reliably scoped to just this team (the top-level field looked
  // plausibly league-wide instead). Mirrors extension/lib/espnParse.ts's
  // identical choice.
  pendingTransactions?: Array<{
    id: string;
    status: string;
    // Confirmed live, 2026-09-24: not always present — a pending
    // transaction ESPN hasn't scheduled a process time for yet (seen on a
    // rotating-priority league) sends this as null/missing rather than a
    // real epoch-ms number. new Date(null-or-undefined).toISOString()
    // throws a RangeError ("Invalid time value"), which was silently
    // killing the whole autopilot decide/sweep pass whenever a team had
    // one of these — see EspnPendingTransaction.processDate below for the
    // parsed-side fix.
    processDate: number | null;
    items: Array<{ playerId: number; type: string }>;
    // Confirmed against a real captured pending FAAB claim (bidAmount: 5) —
    // absent/0 on a rotating-priority league's own pending claims, never
    // observed null there, but kept optional since a non-FAAB league was
    // never confirmed to omit the key entirely vs. sending 0.
    bidAmount?: number;
  }>;
  // Confirmed against a real mTransactions2 capture of the league's own
  // "Transaction Counter" page — this is the exact same per-team object
  // that page renders, not a derived/approximated count.
  transactionCounter?: {
    acquisitions: number;
    acquisitionBudgetSpent: number;
    drops: number;
    trades: number;
    moveToActive: number;
    moveToIR: number;
    matchupAcquisitionTotals?: Record<string, number>;
  };
}

interface EspnLeagueResponse {
  scoringPeriodId?: number;
  settings?: {
    name?: string;
    size?: number;
    rosterSettings?: { lineupSlotCounts?: Record<string, number> };
    // Confirmed against a real mSettings response (a live, non-FAAB test
    // league) — acquisitionBudget/waiverProcessDays/waiverProcessHour are
    // all present even when isUsingAcquisitionBudget is false, not FAAB-only
    // fields.
    acquisitionSettings?: {
      // isUsingAcquisitionBudget distinguishes a FAAB league (bid-amount
      // waivers, not modeled by postEspnWaiverTransaction) from this
      // project's only confirmed case, rotating priority
      // (acquisitionType "WAIVERS_TRADITIONAL").
      isUsingAcquisitionBudget?: boolean;
      acquisitionBudget?: number;
      waiverProcessDays?: string[];
      waiverProcessHour?: number;
      // Confirmed on the same real mTransactions2 capture as
      // transactionCounter above, sitting right alongside the
      // already-parsed fields on the identical acquisitionSettings object
      // — not a separate fetch. -1 means "no limit" for both; this
      // league's own capture had both set to -1, confirming the sentinel
      // rather than assuming it.
      acquisitionLimit?: number;
      matchupAcquisitionLimit?: number;
      // Real observed value: "WAIVERS_TRADITIONAL" for this project's only
      // confirmed (rotating-priority) league. A FAAB league's value is
      // still unconfirmed — isUsingAcquisitionBudget remains the one
      // relied on for that distinction until a FAAB league's own capture
      // exists.
      acquisitionType?: string;
    };
    // Confirmed via a real mDraftDetail capture on a real, not-yet-drafted
    // league — `date` (epoch ms) matched the commissioner-set draft time
    // exactly. Present alongside draftDetail below on the same response,
    // not a separate view despite the "mDraftDetail" view name suggesting
    // draftDetail alone.
    draftSettings?: { date?: number };
  };
  // Same mDraftDetail view as draftSettings above. `drafted` gates whether
  // draftSettings.date is still meaningful to show — once true, `date` is
  // just whenever the draft happened to start, not a future date to
  // surface to the user.
  draftDetail?: { drafted?: boolean };
  teams: EspnTeam[];
}

// Confirmed by testing: ESPN expects the *raw* espn_s2 value (containing
// literal / and + characters) in the Cookie header, not the percent-encoded
// form some browsers show when you copy it from dev tools. Decoding here
// means the connect flow can accept whatever the user pastes either way.
// Exported so lib/espn/write.ts (a separate outbound call to ESPN's write
// host) can build the identical Cookie header without re-deriving this edge
// case a second time.
export function buildEspnCookieHeader(auth: EspnAuth): string {
  const rawS2 = auth.espnS2.includes("%") ? decodeURIComponent(auth.espnS2) : auth.espnS2;
  return `espn_s2=${rawS2}; SWID=${auth.swid}`;
}

async function espnGet<T>(
  leagueId: string,
  seasonYear: number,
  views: string[],
  auth: EspnAuth
): Promise<T> {
  const viewParams = views.map((v) => `view=${v}`).join("&");
  const url = `${BASE_URL}/seasons/${seasonYear}/segments/0/leagues/${leagueId}?${viewParams}`;

  const res = await fetch(url, {
    // Defense in depth alongside the no-store on this route's own response
    // (see app/api/leagues/[id]/roster/route.ts) — this reflects live,
    // rapidly-changing ESPN state (a pending waiver can appear/disappear
    // within seconds), so nothing in this chain should ever cache it.
    cache: "no-store",
    headers: {
      Cookie: buildEspnCookieHeader(auth),
    },
  });

  // ESPN returns a 302 to the generic fantasy homepage for bad auth/private
  // leagues rather than a clean 401 — `redirect: "manual"` isn't reliable
  // here across runtimes, so treat any non-JSON, non-ok response as an
  // auth failure rather than trying to parse it.
  if (!res.ok) {
    throw new Error(`ESPN league fetch failed: ${res.status}`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new Error(
      "ESPN didn't return league data — league ID may be wrong, or espn_s2/SWID may be expired."
    );
  }

  return res.json() as Promise<T>;
}

export interface EspnTeamOption {
  teamId: number;
  teamName: string;
  playerCount: number;
}

export async function getEspnLeagueTeams(
  leagueId: string,
  seasonYear: number,
  auth: EspnAuth
): Promise<{ leagueName: string; teams: EspnTeamOption[] }> {
  const data = await espnGet<EspnLeagueResponse>(
    leagueId,
    seasonYear,
    ["mTeam", "mSettings", "mRoster"],
    auth
  );

  return {
    leagueName: data.settings?.name ?? "Your ESPN League",
    teams: data.teams.map((t) => ({
      teamId: t.id,
      teamName: t.name,
      playerCount: t.roster?.entries?.length ?? 0,
    })),
  };
}

// Every team's roster is present in the same mRoster response, not just
// the requesting team's — already relied on elsewhere (see
// positionContention in getEspnTeamRosterDetailed, which reads every
// OTHER team's roster.entries from this identical fetch). This is that
// same fact used for a different purpose: resolving a raw ESPN player id
// or team id from the league activity feed (lib/espn/activity.ts) to a
// name, without a second fetch. Only covers players currently on a
// roster — a player dropped long enough ago to be a true free agent
// again, or never on any roster this session has seen, falls back to a
// numeric label at the call site, same as every other "can't resolve
// this id" case in this codebase.
export async function getEspnLeagueDirectory(
  leagueId: string,
  seasonYear: number,
  auth: EspnAuth
): Promise<{ teamNames: Map<number, string>; playerNames: Map<number, string> }> {
  const data = await espnGet<EspnLeagueResponse>(leagueId, seasonYear, ["mTeam", "mSettings", "mRoster"], auth);

  const teamNames = new Map<number, string>();
  const playerNames = new Map<number, string>();
  for (const team of data.teams) {
    teamNames.set(team.id, team.name);
    for (const entry of team.roster?.entries ?? []) {
      playerNames.set(entry.playerId, entry.playerPoolEntry.player.fullName);
    }
  }
  return { teamNames, playerNames };
}

export interface EspnRosterPlayer {
  espnPlayerId: number;
  name: string;
  position: string;
  proTeamId: number;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
}

// ESPN's lineup slot IDs: anything >= 20 is bench/IR, not a starting slot.
const BENCH_SLOT_IDS = new Set([20, 21]);

export async function getEspnTeamRoster(
  leagueId: string,
  seasonYear: number,
  teamId: number,
  auth: EspnAuth
): Promise<EspnRosterPlayer[]> {
  const data = await espnGet<EspnLeagueResponse>(leagueId, seasonYear, ["mRoster"], auth);
  const team = data.teams.find((t) => t.id === teamId);
  if (!team?.roster) return [];

  return team.roster.entries.map((entry) => {
    const player = entry.playerPoolEntry.player;
    // Confirmed: healthy players carry injuryStatus "ACTIVE", not null —
    // treat that as "nothing to flag" same as Sleeper/Sportradar's null.
    const status = player.injuryStatus;
    return {
      espnPlayerId: entry.playerId,
      name: player.fullName,
      position: POSITION_MAP[player.defaultPositionId] ?? `POS_${player.defaultPositionId}`,
      proTeamId: player.proTeamId,
      team: espnProTeamIdToSleeperAbbr(player.proTeamId),
      injuryStatus: status && status !== "ACTIVE" ? status : null,
      isStarter: !BENCH_SLOT_IDS.has(entry.lineupSlotId),
    };
  });
}

// lineupSlotId, NOT defaultPositionId — a completely different id space from
// POSITION_MAP above despite overlapping numbers (defaultPositionId 4 is TE;
// lineupSlotId 4 is WR). Mirrors extension/lib/espnParse.ts's identical
// constant of the same name exactly — that file's own comments are visibly
// paranoid about this exact confusion, worth carrying the same care here.
// FLEX (23) deliberately excluded — it accepts RB/WR/TE, so "is FLEX empty"
// can't be checked against one single position the same way.
const SINGLE_POSITION_LINEUP_SLOTS: Record<number, string> = { 0: "QB", 2: "RB", 4: "WR", 6: "TE", 16: "D/ST", 17: "K" };

// lineupSlotId is a fixed, platform-wide ESPN enum (not league-specific) —
// confirmed against a real captured mSettings response where
// lineupSlotCounts["21"]=1 lined up with BENCH_SLOT_IDS already treating 21
// as non-starter, and ["23"]=1 lined up with this file's own FLEX-excluded
// comment above. A league not using IR/FLEX just reports a 0 count for it,
// same as any other unused slot — these ids are still correct to check for.
// Exported for lib/autopilot/lineupDecisions.ts — confirmed instant and
// reversible via a real captured move-to-IR/back-to-bench/back-to-IR
// sequence (a plain ROSTER/LINEUP transaction, same as any other lineup
// move, just targeting this slot id).
export const IR_SLOT_ID = 21;
// Exported for lib/autopilot/lineupDecisions.ts — see its
// FLEX_ELIGIBLE_POSITIONS for what actually fills this slot.
export const FLEX_SLOT_ID = 23;

export interface EmptyStarterSlot {
  lineupSlotId: number;
  position: string;
}

export interface EspnRosterEntryDetailed extends EspnRosterPlayer {
  // ESPN's own numeric player id (entry.playerId) — getEspnTeamRoster above
  // never captured this since its only consumer (the read-only dashboard)
  // never needed it, but every write transaction requires it.
  espnPlayerId: number;
  // Raw slot id, not just the derived isStarter boolean — a write needs to
  // say exactly which slot a player is moving from/to, not just "starter or
  // not."
  lineupSlotId: number;
  // This week's ESPN-projected fantasy points — see extractProjectedPoints.
  // null, not 0, when ESPN hasn't published one yet.
  projectedPoints: number | null;
  seasonOutlook: string | null;
  // False for ESPN's own "Undroppable" players — see EspnPlayer's comment.
  // Defaults true (droppable) when ESPN omits the field, matching the
  // field's own apparent default for ordinary players.
  droppable: boolean;
  // This player's NFL team has no game this scoringPeriodId — see
  // EspnPlayerStatEntry's `stats` comment for how this is actually
  // detected. Distinct from injuryStatus; a bye-week player is never
  // injured. Decision engines must never suggest starting one of these.
  onBye: boolean;
  // True once this player's own NFL game has kicked off — see
  // EspnRosterEntry's comment. A locked starter can no longer be benched;
  // a locked bench player can no longer be started. ESPN rejects either
  // outright, so decision engines must treat this as a hard stop, not
  // just a preference.
  gameLocked: boolean;
}

export interface EspnPendingTransaction {
  id: string;
  status: string;
  processDate: string | null; // ISO — converted from ESPN's epoch-ms at parse time; null when ESPN hasn't scheduled one yet
  items: Array<{ espnPlayerId: number; type: string }>;
  // Only meaningful in a FAAB league — null (not 0) when ESPN doesn't send
  // the field at all, matching this project's usual "don't invent a
  // meaningful-looking default" convention.
  bidAmount: number | null;
}

// No new fetch — every field here comes from the same mSettings view
// getEspnTeamRosterDetailed already requests. Previously discarded after
// computing isFaabLeague/lineupSlotCounts inline; broken out so callers can
// persist a snapshot (see lib/espn/syncLeagueSettings.ts) instead of every
// consumer re-deriving its own subset.
export interface EspnLeagueSettingsSummary {
  waiverType: "faab" | "priority";
  acquisitionBudget: number | null;
  waiverProcessDays: string[] | null;
  waiverProcessHour: number | null;
  irSlotEnabled: boolean;
  flexSlotEnabled: boolean;
  lineupSlotCounts: Record<string, number>;
  // null means unlimited (ESPN's own -1 sentinel) — see acquisitionType's
  // comment on EspnLeagueResponse for how this was confirmed.
  acquisitionLimit: number | null;
  matchupAcquisitionLimit: number | null;
}

export interface EspnTransactionCounter {
  acquisitions: number;
  acquisitionBudgetSpent: number;
  drops: number;
  trades: number;
  moveToActive: number;
  moveToIR: number;
  // Keyed by scoring/matchup period id (as a string, matching ESPN's own
  // key type) — confirmed present as an empty object on a real capture
  // (no matchup-scoped acquisitions yet that season), not confirmed
  // populated. This is the field to check against
  // settings.matchupAcquisitionLimit for a given week; acquisitions above
  // is the season-cumulative total to check against acquisitionLimit.
  matchupAcquisitionTotals: Record<string, number>;
}

export interface EspnTeamRosterDetailed {
  players: EspnRosterEntryDetailed[];
  scoringPeriodId: number;
  emptyStarterSlots: EmptyStarterSlot[];
  settings: EspnLeagueSettingsSummary;
  // Epoch ms of the commissioner-scheduled draft — null once the draft has
  // actually happened (see draftDetail.drafted) or if no date's been set
  // yet, not just whenever picks[] last changed.
  draftDate: number | null;
  // Rotating waiver priority, 1 = first — only meaningful when
  // isFaabLeague is false. Confirmed present directly on the team object
  // (team.waiverRank), same response already being parsed.
  waiverRank: number | null;
  pendingTransactions: EspnPendingTransaction[];
  // Team count (settings.size) — used to scale "is this good priority"
  // relative to actual league size rather than an arbitrary absolute
  // cutoff (see the priority-cost advisory in the dashboard/extension UI).
  leagueSize: number | null;
  // Defaults to true (fails closed) when the field is missing, so
  // priority-cost advisory never fires on a guess.
  isFaabLeague: boolean;
  // Per-position competitive-landscape signal, keyed by position label
  // ("QB", "RB", ...). ESPN never exposes what any other team has actually
  // queued on waivers (confirmed directly: every other team's
  // pendingTransactions comes back completely absent from this same
  // response, not just empty — standard practice across fantasy platforms,
  // not a gap in what this project pulls). This is the honest substitute:
  // every team's current ROSTER is visible in the same response already
  // being fetched here, so "how many other teams also have zero players at
  // this position" is a real, computable proxy for contention risk, not a
  // guess.
  positionContention: Record<string, PositionContention>;
  // null only when ESPN omits the field entirely (never observed live) —
  // distinct from settings.acquisitionLimit being null for "no limit".
  transactionCounter: EspnTransactionCounter | null;
  // This user's own team display info — real ESPN name/logo, not the
  // league's name (see the header team switcher). Null only if the team
  // itself wasn't found in the response at all (shouldn't happen for a
  // real connected team, but this whole function already falls back
  // gracefully elsewhere when that's true).
  teamName: string | null;
  teamLogoUrl: string | null;
}

// Converts ESPN's -1 "no limit" sentinel to null, confirmed against this
// league's own real capture (acquisitionLimit: -1, matchupAcquisitionLimit:
// -1.0) — never guessed, since a league that actually enforces a limit
// would show a real positive number instead.
function normalizeAcquisitionLimit(value: number | undefined): number | null {
  return value === undefined || value < 0 ? null : value;
}

export interface PositionContention {
  // Other teams (not this one) with zero rostered players at this
  // position.
  teamsWithGap: number;
  // Of those, how many have better (lower) waiver priority than this team
  // — the ones actually capable of beating a contested claim.
  teamsWithGapAheadInPriority: number;
}

// Sibling to getEspnTeamRoster, not a replacement — that function already
// has two consumers (the dashboard's read-only view, and the connect-flow
// roster preview) whose return shape shouldn't change out from under them.
// This one exists specifically for lib/espn/write.ts's callers, which need
// espnPlayerId/lineupSlotId/scoringPeriodId/emptyStarterSlots that the
// original never captured.
export async function getEspnTeamRosterDetailed(
  leagueId: string,
  seasonYear: number,
  teamId: number,
  auth: EspnAuth
): Promise<EspnTeamRosterDetailed> {
  // Exact view= set confirmed from a real captured mRoster request, kept
  // verbatim rather than trimmed — see extension/entrypoints/espn-
  // interceptor.content.ts's buildRosterPollUrl, the identical list. This
  // used to be just ["mRoster", "mSettings"], trimmed down to "only what
  // this function's fields obviously need" — that trim silently dropped
  // waiverRank/pendingTransactions (only populated by mPendingTransactions,
  // not by mRoster/mSettings at all, confirmed by a real empty response
  // despite a genuine pending claim existing), exactly the failure mode
  // this comment now warns against.
  const data = await espnGet<EspnLeagueResponse>(
    leagueId,
    seasonYear,
    ["mDraftDetail", "mLiveScoring", "mMatchupScore", "mPendingTransactions", "mPositionalRatings", "mRoster", "mSettings", "mTeam", "mTransactions2", "modular", "mNav"],
    auth
  );
  const team = data.teams.find((t) => t.id === teamId);
  const leagueSize = data.settings?.size ?? null;
  const isFaabLeague = data.settings?.acquisitionSettings?.isUsingAcquisitionBudget ?? true;
  const lineupSlotCounts = data.settings?.rosterSettings?.lineupSlotCounts ?? {};
  const settings: EspnLeagueSettingsSummary = {
    waiverType: isFaabLeague ? "faab" : "priority",
    acquisitionBudget: data.settings?.acquisitionSettings?.acquisitionBudget ?? null,
    waiverProcessDays: data.settings?.acquisitionSettings?.waiverProcessDays ?? null,
    waiverProcessHour: data.settings?.acquisitionSettings?.waiverProcessHour ?? null,
    irSlotEnabled: (lineupSlotCounts[String(IR_SLOT_ID)] ?? 0) > 0,
    flexSlotEnabled: (lineupSlotCounts[String(FLEX_SLOT_ID)] ?? 0) > 0,
    lineupSlotCounts,
    acquisitionLimit: normalizeAcquisitionLimit(data.settings?.acquisitionSettings?.acquisitionLimit),
    matchupAcquisitionLimit: normalizeAcquisitionLimit(data.settings?.acquisitionSettings?.matchupAcquisitionLimit),
  };
  const draftDate = data.draftDetail?.drafted ? null : (data.settings?.draftSettings?.date ?? null);
  if (!team?.roster) {
    return {
      players: [],
      scoringPeriodId: data.scoringPeriodId ?? 0,
      emptyStarterSlots: [],
      waiverRank: null,
      pendingTransactions: [],
      leagueSize,
      isFaabLeague,
      positionContention: {},
      settings,
      draftDate,
      transactionCounter: normalizeTransactionCounter(team?.transactionCounter),
      teamName: team?.name ?? null,
      teamLogoUrl: team?.logo ?? null,
    };
  }

  const players: EspnRosterEntryDetailed[] = team.roster.entries.map((entry) => {
    const player = entry.playerPoolEntry.player;
    const status = player.injuryStatus;
    return {
      espnPlayerId: entry.playerId,
      name: player.fullName,
      position: POSITION_MAP[player.defaultPositionId] ?? `POS_${player.defaultPositionId}`,
      proTeamId: player.proTeamId,
      team: espnProTeamIdToSleeperAbbr(player.proTeamId),
      injuryStatus: status && status !== "ACTIVE" ? status : null,
      isStarter: !BENCH_SLOT_IDS.has(entry.lineupSlotId),
      lineupSlotId: entry.lineupSlotId,
      projectedPoints: extractProjectedPoints(player, seasonYear, data.scoringPeriodId ?? 0),
      seasonOutlook: player.seasonOutlook ?? null,
      droppable: player.droppable ?? true,
      onBye: isPlayerOnBye(player, seasonYear, data.scoringPeriodId ?? 0),
      gameLocked: entry.playerPoolEntry.lineupLocked ?? false,
    };
  });

  // A truly empty starter slot has no roster entry at all to be missing
  // from — ESPN doesn't emit a placeholder for it — so the only way to
  // notice one is expected count (league settings) vs. occupied count
  // (entries actually at that lineupSlotId) coming out unequal. Mirrors
  // extension/lib/espnParse.ts's parseEspnRoster exactly.
  const emptyStarterSlots: EmptyStarterSlot[] = [];
  for (const [slotIdStr, position] of Object.entries(SINGLE_POSITION_LINEUP_SLOTS)) {
    const slotId = Number(slotIdStr);
    const expected = lineupSlotCounts[slotIdStr] ?? 0;
    const occupied = team.roster.entries.filter((e) => e.lineupSlotId === slotId).length;
    for (let i = occupied; i < expected; i++) {
      emptyStarterSlots.push({ lineupSlotId: slotId, position });
    }
  }
  // FLEX excluded above (accepts RB/WR/TE, not one single position) — same
  // expected-vs-occupied-count detection, just kept separate since its
  // "position" is a fixed label rather than a lookup, and
  // lib/autopilot/lineupDecisions.ts's FLEX_ELIGIBLE_POSITIONS is what
  // actually resolves "FLEX" to real fillable positions downstream.
  {
    const expected = lineupSlotCounts[String(FLEX_SLOT_ID)] ?? 0;
    const occupied = team.roster.entries.filter((e) => e.lineupSlotId === FLEX_SLOT_ID).length;
    for (let i = occupied; i < expected; i++) {
      emptyStarterSlots.push({ lineupSlotId: FLEX_SLOT_ID, position: "FLEX" });
    }
  }

  // No new fetch — every other team's roster is already present in this
  // same response (confirmed live: real, differentiated per-team roster
  // counts came back for all 6 teams in a real league, not just this one).
  const myWaiverRank = team.waiverRank ?? null;
  const positionContention: Record<string, PositionContention> = {};
  for (const position of new Set(Object.values(SINGLE_POSITION_LINEUP_SLOTS))) {
    let teamsWithGap = 0;
    let teamsWithGapAheadInPriority = 0;
    for (const other of data.teams) {
      if (other.id === teamId) continue;
      const hasPosition = (other.roster?.entries ?? []).some(
        (e) => (POSITION_MAP[e.playerPoolEntry.player.defaultPositionId] ?? null) === position
      );
      if (!hasPosition) {
        teamsWithGap++;
        if (myWaiverRank !== null && other.waiverRank !== undefined && other.waiverRank < myWaiverRank) {
          teamsWithGapAheadInPriority++;
        }
      }
    }
    positionContention[position] = { teamsWithGap, teamsWithGapAheadInPriority };
  }

  return {
    players,
    // Confirmed present with this view set — real scoringPeriodId values
    // (e.g. 1) were seen directly in live transaction bodies during Phase 1
    // testing. Falls back to 0 only as a defensive default, not because
    // this is still an open question.
    scoringPeriodId: data.scoringPeriodId ?? 0,
    emptyStarterSlots,
    waiverRank: team.waiverRank ?? null,
    pendingTransactions: (team.pendingTransactions ?? []).map((t) => ({
      id: t.id,
      status: t.status,
      processDate: t.processDate ? new Date(t.processDate).toISOString() : null,
      items: t.items.map((i) => ({ espnPlayerId: i.playerId, type: i.type })),
      bidAmount: t.bidAmount ?? null,
    })),
    leagueSize,
    isFaabLeague,
    positionContention,
    settings,
    draftDate,
    transactionCounter: normalizeTransactionCounter(team.transactionCounter),
    teamName: team.name ?? null,
    teamLogoUrl: team.logo ?? null,
  };
}

function normalizeTransactionCounter(
  raw: EspnTeam["transactionCounter"]
): EspnTransactionCounter | null {
  if (!raw) return null;
  return { ...raw, matchupAcquisitionTotals: raw.matchupAcquisitionTotals ?? {} };
}

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { getAllPlayers, getLeagueRosters } from "@/lib/sleeper/client";
import {
  getEspnTeamRosterDetailed,
  type EmptyStarterSlot,
  type EspnPendingTransaction,
  type PositionContention,
} from "@/lib/espn/client";
import { getEspnProTeamSchedules } from "@/lib/espn/proTeamSchedules";
import { getEspnPositionAgainstOpponent } from "@/lib/espn/positionAgainstOpponent";
import { resolveOnBye, buildPlayerMatchup, type PlayerMatchup } from "@/lib/espn/matchupContext";
import { buildNameTeamIndex, lookupByNameTeam } from "@/lib/players/nameMatch";
import { fetchPlayersByTeams } from "@/lib/players/fetchPlayersByTeams";
import { computeCloseCallFlags } from "@/lib/signals/closeCallFlags";
import { syncLeagueSettingsIfStale } from "@/lib/espn/syncLeagueSettings";

// Common shape both platforms normalize into for the dashboard.
// espnPlayerId/lineupSlotId are ESPN-only (null for Sleeper) — added so the
// dashboard can execute a lineup swap/fill, which needs ESPN's own numeric
// player id and current slot id, not just isStarter.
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
  // A verdict that genuinely changed since the prior recommendation for
  // this player — see lib/signals/closeCallFlags.ts's VerdictTrend. null
  // when there's nothing to compare (no prior recommendation) or nothing
  // changed; independent of isCloseCall (a player can be trending down
  // without currently being a fresh close call, or vice versa).
  verdictTrend: "up" | "down" | null;
  verdictTrendReason: string | null;
  // ESPN-only — false/null for Sleeper, which has no equivalent write path
  // (and so no autopilot decisions) to explain these against.
  onBye: boolean;
  gameLocked: boolean;
  matchup: PlayerMatchup | null;
}

interface BasePlayer {
  playerId: string;
  sleeperPlayerId: string | null;
  espnPlayerId: number | null;
  lineupSlotId: number | null;
  name: string;
  position: string | null;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
  onBye: boolean;
  gameLocked: boolean;
  matchup: PlayerMatchup | null;
}

// Given a persisted league id, loads it and fetches the live roster for
// whichever platform it is. ESPN's espn_s2/SWID never leave this route
// decrypted — they're pulled from the DB, decrypted in memory, used for one
// outbound fetch, and discarded.
//
// Also resolves each player to our global sleeper_player_id (native for
// Sleeper rosters, matched by name+team for ESPN rosters — see
// lib/players/nameMatch.ts) and, only when viewing the live current season
// and week, attaches a zero-cost isCloseCall flag from the ambiguity
// heuristic. Signals only ever get populated going forward from today, so
// past-season views never get this enrichment — there's nothing to show.
//
// resolveAuthedUser (bearer or cookie) instead of a direct cookie-session
// check — the popup's "check your team quickly" view (extension/components/
// TeamQuickView.tsx) calls this via bearer token, same as every other
// extension-facing route. The admin client bypasses RLS, so the league
// lookup is scoped to authed.userId explicitly instead of relying on a
// database policy to do it.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(_req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();
  const { data: league, error } = await admin
    .from("leagues")
    .select("*")
    .eq("id", id)
    .eq("user_id", authed.userId)
    .single();
  if (error || !league) {
    return NextResponse.json({ error: "League not found." }, { status: 404 });
  }

  try {
    let basePlayers: BasePlayer[];
    // ESPN-only — stay null/[] for a Sleeper league below (Sleeper's public
    // API is read-only for third parties, so there's no equivalent write
    // path to support here).
    let scoringPeriodId: number | null = null;
    let emptyStarterSlots: EmptyStarterSlot[] = [];
    let waiverRank: number | null = null;
    let pendingTransactions: EspnPendingTransaction[] = [];
    let leagueSize: number | null = null;
    // Defaults true (fails closed) — matches getEspnTeamRosterDetailed's
    // own default, so a Sleeper league (which never sets this) can't be
    // mistaken for a confirmed rotating-priority league by anything
    // downstream that reads this flag.
    let isFaabLeague = true;
    let positionContention: Record<string, PositionContention> = {};
    let draftDate: number | null = null;

    if (league.platform === "sleeper") {
      const [rosters, allPlayers] = await Promise.all([
        getLeagueRosters(league.sleeper_league_id),
        getAllPlayers(),
      ]);
      const roster = rosters.find((r) => r.roster_id === league.sleeper_roster_id);
      if (!roster) return NextResponse.json({ error: "Roster not found." }, { status: 404 });

      basePlayers = (roster.players ?? [])
        .map((playerId) => allPlayers[playerId])
        .filter((p): p is NonNullable<typeof p> => Boolean(p))
        .map((p) => ({
          playerId: p.player_id,
          sleeperPlayerId: p.player_id,
          espnPlayerId: null,
          lineupSlotId: null,
          name: p.full_name ?? `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
          position: p.position,
          team: p.team,
          injuryStatus: p.injury_status,
          isStarter: roster.starters?.includes(p.player_id) ?? false,
          onBye: false,
          gameLocked: false,
          matchup: null,
        }));
    } else if (league.platform === "espn") {
      const auth = {
        espnS2: decryptSecret(league.espn_s2_encrypted),
        swid: decryptSecret(league.espn_swid_encrypted),
      };
      const seasonYear = Number(league.season);
      const [detailed, schedules, positionAgainstOpponent] = await Promise.all([
        getEspnTeamRosterDetailed(league.espn_league_id, seasonYear, league.espn_team_id, auth),
        // Public/unauthenticated and best-effort — see
        // lib/espn/matchupContext.ts's own comment on why a failure here
        // must never take down the whole roster read.
        getEspnProTeamSchedules(seasonYear).catch(() => null),
        getEspnPositionAgainstOpponent(league.espn_league_id, seasonYear, auth).catch(() => null),
      ]);
      const rosterPlayers = detailed.players;
      scoringPeriodId = detailed.scoringPeriodId;
      emptyStarterSlots = detailed.emptyStarterSlots;
      waiverRank = detailed.waiverRank;
      pendingTransactions = detailed.pendingTransactions;
      leagueSize = detailed.leagueSize;
      isFaabLeague = detailed.isFaabLeague;
      positionContention = detailed.positionContention;
      draftDate = detailed.draftDate;

      await syncLeagueSettingsIfStale(
        admin,
        league.id,
        league.settings_synced_at,
        league.team_name,
        detailed.settings,
        detailed.teamName,
        detailed.teamLogoUrl
      );

      // Match each ESPN roster player to our global sleeper_player_id by
      // name+team. Scoped to an IN-list of this roster's TEAMS (~9-10
      // distinct teams for a ~15-20 player roster), so no pagination
      // concern like the full-table lookups elsewhere in the signals
      // pipeline — filtering by literal full_name instead (the previous
      // approach) silently dropped any player whose ESPN fullName carries
      // a suffix our cache doesn't ("Kenneth Walker III" vs "Kenneth
      // Walker"), confirmed via a real repro: normalizeName already
      // strips those, but only for candidates that actually got fetched,
      // and an exact-name prefilter fetched zero for them.
      const teams = [...new Set(rosterPlayers.map((p) => p.team).filter((t): t is string => !!t))];
      const candidates = await fetchPlayersByTeams(admin, teams);
      const nameTeamIndex = buildNameTeamIndex(
        Object.fromEntries(
          (candidates ?? []).map((c) => [c.sleeper_player_id, { full_name: c.full_name, team: c.nfl_team }])
        )
      );

      basePlayers = rosterPlayers.map((p) => ({
        playerId: p.name,
        // Team defenses can't be name-matched — ESPN calls it "Patriots
        // D/ST", Sleeper's cache has it as "New England Patriots" (built
        // from first_name/last_name, since Sleeper gives defenses no
        // full_name at all). But Sleeper's defense player_id IS just the
        // team abbreviation, so this is a deterministic lookup, not a guess.
        sleeperPlayerId:
          p.position === "D/ST"
            ? (p.team ?? null)
            : p.team
              ? lookupByNameTeam(nameTeamIndex, p.name, p.team)
              : null,
        espnPlayerId: p.espnPlayerId,
        lineupSlotId: p.lineupSlotId,
        name: p.name,
        position: p.position,
        onBye: resolveOnBye(p.proTeamId, detailed.scoringPeriodId, schedules, p.onBye),
        gameLocked: p.gameLocked,
        matchup: buildPlayerMatchup(p, detailed.scoringPeriodId, schedules, positionAgainstOpponent),
        team: p.team,
        injuryStatus: p.injuryStatus,
        isStarter: p.isStarter,
      }));
    } else {
      return NextResponse.json({ error: "Unknown platform." }, { status: 400 });
    }

    const { closeCallIds, trends, signalsSeason, signalsWeek, signalsSeasonType } = await computeCloseCallFlags(
      basePlayers,
      { season: String(league.season) }
    );

    const players: RosterPlayer[] = basePlayers
      .map((p) => ({
        ...p,
        isCloseCall: p.sleeperPlayerId ? closeCallIds.has(p.sleeperPlayerId) : false,
        verdictTrend: p.sleeperPlayerId ? (trends.get(p.sleeperPlayerId)?.trend ?? null) : null,
        verdictTrendReason: p.sleeperPlayerId ? (trends.get(p.sleeperPlayerId)?.reason ?? null) : null,
      }))
      .sort((a, b) => Number(b.isStarter) - Number(a.isStarter));

    return NextResponse.json({
      platform: league.platform,
      leagueName: league.league_name,
      players,
      signalsSeason,
      signalsWeek,
      signalsSeasonType,
      scoringPeriodId,
      emptyStarterSlots,
      waiverRank,
      pendingTransactions,
      leagueSize,
      isFaabLeague,
      positionContention,
      draftDate,
    // Live, per-user, rapidly-changing ESPN state (a cancelled or newly-
    // submitted waiver claim should be reflected on the very next fetch,
    // not until a hard page refresh) — never safe to cache at any layer.
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load that roster." },
      { status: 500 }
    );
  }
}

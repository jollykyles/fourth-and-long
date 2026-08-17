import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { getAllPlayers, getLeagueRosters } from "@/lib/sleeper/client";
import { getEspnTeamRoster } from "@/lib/espn/client";
import { buildNameTeamIndex, lookupByNameTeam } from "@/lib/players/nameMatch";
import { computeCloseCallFlags } from "@/lib/signals/closeCallFlags";

// Common shape both platforms normalize into for the dashboard.
interface RosterPlayer {
  playerId: string;
  sleeperPlayerId: string | null;
  name: string;
  position: string | null;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
  isCloseCall: boolean;
}

interface BasePlayer {
  playerId: string;
  sleeperPlayerId: string | null;
  name: string;
  position: string | null;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
}

// Given a persisted league id, loads it (RLS-scoped to the signed-in user)
// and fetches the live roster for whichever platform it is. ESPN's
// espn_s2/SWID never leave this route decrypted — they're pulled from the
// DB, decrypted in memory, used for one outbound fetch, and discarded.
//
// Also resolves each player to our global sleeper_player_id (native for
// Sleeper rosters, matched by name+team for ESPN rosters — see
// lib/players/nameMatch.ts) and, only when viewing the live current season
// and week, attaches a zero-cost isCloseCall flag from the ambiguity
// heuristic. Signals only ever get populated going forward from today, so
// past-season views never get this enrichment — there's nothing to show.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const { data: league, error } = await supabase.from("leagues").select("*").eq("id", id).single();
  if (error || !league) {
    return NextResponse.json({ error: "League not found." }, { status: 404 });
  }

  try {
    let basePlayers: BasePlayer[];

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
          name: p.full_name ?? `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
          position: p.position,
          team: p.team,
          injuryStatus: p.injury_status,
          isStarter: roster.starters?.includes(p.player_id) ?? false,
        }));
    } else if (league.platform === "espn") {
      const auth = {
        espnS2: decryptSecret(league.espn_s2_encrypted),
        swid: decryptSecret(league.espn_swid_encrypted),
      };
      const seasonYear = Number(league.season);
      const rosterPlayers = await getEspnTeamRoster(
        league.espn_league_id,
        seasonYear,
        league.espn_team_id,
        auth
      );

      // Match each ESPN roster player to our global sleeper_player_id by
      // name+team. Scoped to an IN-list of this roster's names (~15-20
      // players), so no pagination concern like the full-table lookups
      // elsewhere in the signals pipeline.
      const admin = createAdminClient();
      const names = rosterPlayers.map((p) => p.name);
      const { data: candidates } = await admin
        .from("players")
        .select("sleeper_player_id, full_name, nfl_team")
        .in("full_name", names.length > 0 ? names : [""]);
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
        name: p.name,
        position: p.position,
        team: p.team,
        injuryStatus: p.injuryStatus,
        isStarter: p.isStarter,
      }));
    } else {
      return NextResponse.json({ error: "Unknown platform." }, { status: 400 });
    }

    const { closeCallIds, signalsSeason, signalsWeek, signalsSeasonType } = await computeCloseCallFlags(
      basePlayers,
      { season: String(league.season) }
    );

    const players: RosterPlayer[] = basePlayers
      .map((p) => ({
        ...p,
        isCloseCall: p.sleeperPlayerId ? closeCallIds.has(p.sleeperPlayerId) : false,
      }))
      .sort((a, b) => Number(b.isStarter) - Number(a.isStarter));

    return NextResponse.json({
      platform: league.platform,
      leagueName: league.league_name,
      players,
      signalsSeason,
      signalsWeek,
      signalsSeasonType,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load that roster." },
      { status: 500 }
    );
  }
}

import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { getAllPlayers, getLeagueRosters } from "@/lib/sleeper/client";
import { getEspnTeamRoster } from "@/lib/espn/client";

// Common shape both platforms normalize into for the dashboard — matches
// the RosterPlayer interface the client previously built itself.
interface RosterPlayer {
  playerId: string;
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
    if (league.platform === "sleeper") {
      const [rosters, allPlayers] = await Promise.all([
        getLeagueRosters(league.sleeper_league_id),
        getAllPlayers(),
      ]);
      const roster = rosters.find((r) => r.roster_id === league.sleeper_roster_id);
      if (!roster) return NextResponse.json({ error: "Roster not found." }, { status: 404 });

      const players: RosterPlayer[] = (roster.players ?? [])
        .map((playerId) => allPlayers[playerId])
        .filter((p): p is NonNullable<typeof p> => Boolean(p))
        .map((p) => ({
          playerId: p.player_id,
          name: p.full_name ?? `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
          position: p.position,
          team: p.team,
          injuryStatus: p.injury_status,
          isStarter: roster.starters?.includes(p.player_id) ?? false,
        }))
        .sort((a, b) => Number(b.isStarter) - Number(a.isStarter));

      return NextResponse.json({ platform: "sleeper", leagueName: league.league_name, players });
    }

    if (league.platform === "espn") {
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

      const players: RosterPlayer[] = rosterPlayers
        .map((p) => ({
          playerId: p.name,
          name: p.name,
          position: p.position,
          team: null,
          injuryStatus: p.injuryStatus,
          isStarter: p.isStarter,
        }))
        .sort((a, b) => Number(b.isStarter) - Number(a.isStarter));

      return NextResponse.json({ platform: "espn", leagueName: league.league_name, players });
    }

    return NextResponse.json({ error: "Unknown platform." }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load that roster." },
      { status: 500 }
    );
  }
}

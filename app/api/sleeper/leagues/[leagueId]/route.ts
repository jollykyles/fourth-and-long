import { NextResponse } from "next/server";
import { getLeague, getLeagueRosters, getLeagueUsers } from "@/lib/sleeper/client";

// Powers the connect-league picker: given a league ID pasted from Sleeper's
// own app, return enough to let the user say "this roster is mine."
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ leagueId: string }> }
) {
  const { leagueId } = await params;

  try {
    const [league, users, rosters] = await Promise.all([
      getLeague(leagueId),
      getLeagueUsers(leagueId),
      getLeagueRosters(leagueId),
    ]);

    const usersById = new Map(users.map((u) => [u.user_id, u]));

    const rosterOptions = rosters.map((roster) => {
      const owner = roster.owner_id ? usersById.get(roster.owner_id) : null;
      return {
        rosterId: roster.roster_id,
        ownerId: roster.owner_id,
        teamName: owner?.metadata?.team_name || owner?.display_name || `Roster ${roster.roster_id}`,
        playerCount: roster.players?.length ?? 0,
      };
    });

    return NextResponse.json({
      leagueName: league.name,
      season: league.season,
      previousLeagueId: league.previous_league_id,
      rosters: rosterOptions,
    });
  } catch {
    return NextResponse.json(
      { error: "Couldn't find that league. Double-check the league ID from Sleeper." },
      { status: 404 }
    );
  }
}

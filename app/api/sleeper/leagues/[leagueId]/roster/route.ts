import { NextResponse } from "next/server";
import { getAllPlayers, getLeagueRosters } from "@/lib/sleeper/client";

// NOTE: this hits Sleeper's full /players/nfl dictionary directly, which
// Sleeper's own guidance says to call at most once a day. That's fine for
// local development against a single league, but once Supabase is wired up
// this should read from the cached `players` table (populated by the daily
// player-sync cron) instead of calling Sleeper live on every request.
export async function GET(req: Request, { params }: { params: Promise<{ leagueId: string }> }) {
  const { leagueId } = await params;
  const rosterId = new URL(req.url).searchParams.get("rosterId");
  if (!rosterId) {
    return NextResponse.json({ error: "rosterId is required" }, { status: 400 });
  }

  try {
    const [rosters, allPlayers] = await Promise.all([getLeagueRosters(leagueId), getAllPlayers()]);
    const roster = rosters.find((r) => r.roster_id === Number(rosterId));
    if (!roster) {
      return NextResponse.json({ error: "Roster not found" }, { status: 404 });
    }

    const players = (roster.players ?? [])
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

    return NextResponse.json({ players });
  } catch {
    return NextResponse.json({ error: "Couldn't load that roster." }, { status: 500 });
  }
}

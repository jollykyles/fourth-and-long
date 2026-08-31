import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";

export interface PlayerTeamRow {
  sleeper_player_id: string;
  full_name: string | null;
  nfl_team: string | null;
}

// Supabase/PostgREST caps a single select() at 1000 rows by default. A
// roster spanning enough different NFL teams pushes the matching player
// pool past that silently — confirmed via a real capture: 13 teams on one
// roster matched 1269 rows in the `players` table, and the query returned
// exactly 1000 with no error, truncating the rest. Two real players
// (Quinshon Judkins, Rhamondre Stevenson) fell in the dropped remainder,
// so lookupByNameTeam never found them — every decision engine reading
// player.sleeperPlayerId as a presence check treated them as if they
// didn't exist, not as a matching failure worth logging. Pages through in
// batches until exhausted instead of trusting one unbounded .in() to
// return everything.
const PAGE_SIZE = 1000;

// Shared by every "match a roster/free-agent list to our players table by
// team" call site (computeTeamDecisions.ts's roster and free-agent
// matching, the roster and roster-flags routes, the cron's news pre-pass)
// — replaces each one's own inline, unpaginated .in("nfl_team", teams)
// query. Empty `teams` short-circuits to [] without querying at all,
// matching what each call site's own `teams.length > 0 ? teams : [""]`
// guard used to exist to avoid (an empty .in() list).
export async function fetchPlayersByTeams(
  admin: ReturnType<typeof createAdminClient>,
  teams: string[]
): Promise<PlayerTeamRow[]> {
  if (teams.length === 0) return [];
  const all: PlayerTeamRow[] = [];
  let from = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { data, error } = await admin
      .from("players")
      .select("sleeper_player_id, full_name, nfl_team")
      .in("nfl_team", teams)
      .range(from, from + PAGE_SIZE - 1);
    if (error || !data) break;
    all.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return all;
}

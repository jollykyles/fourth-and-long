// Sleeper's API is fully public, no auth needed — same endpoints as the web
// app's lib/sleeper/client.ts, reimplemented standalone here since the
// extension is a separate build with no way to import across projects.
const BASE_URL = "https://api.sleeper.app/v1";

async function sleeperGet<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`);
  if (!res.ok) throw new Error(`Sleeper API ${path} failed: ${res.status}`);
  return res.json() as Promise<T>;
}

export interface SleeperLeague {
  league_id: string;
  name: string;
  season: string;
  previous_league_id: string | null;
}

export interface SleeperUser {
  user_id: string;
  display_name: string;
  metadata: { team_name?: string } | null;
}

export interface SleeperRoster {
  roster_id: number;
  owner_id: string | null;
  players: string[] | null;
  starters: string[] | null;
}

export function getLeague(leagueId: string) {
  return sleeperGet<SleeperLeague>(`/league/${leagueId}`);
}

export function getLeagueUsers(leagueId: string) {
  return sleeperGet<SleeperUser[]>(`/league/${leagueId}/users`);
}

export function getLeagueRosters(leagueId: string) {
  return sleeperGet<SleeperRoster[]>(`/league/${leagueId}/rosters`);
}

// Sleeper API is fully public and requires no authentication.
// Docs: https://docs.sleeper.app/ — rate limit is ~90 requests/min per IP.
const BASE_URL = "https://api.sleeper.app/v1";

async function sleeperGet<T>(path: string, opts: { cache?: boolean } = {}): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    // League/roster data changes during games. Next.js's own fetch data
    // cache silently fails (and throws) for responses over 2MB, which the
    // full player dictionary (~19MB) always exceeds — that call opts out
    // and relies on the daily player-sync cron for freshness instead.
    ...(opts.cache === false ? { cache: "no-store" as const } : { next: { revalidate: 60 } }),
  });
  if (!res.ok) {
    throw new Error(`Sleeper API ${path} failed: ${res.status} ${res.statusText}`);
  }
  return res.json() as Promise<T>;
}

export interface SleeperNflState {
  week: number;
  season_type: "pre" | "regular" | "post" | "off";
  season: string;
  display_week: number;
}

export interface SleeperLeague {
  league_id: string;
  name: string;
  season: string;
  sport: string;
  total_rosters: number;
  // Sleeper mints a new league_id every season and chains them backward via
  // this field — null once you've walked back to the league's first season.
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

export interface SleeperPlayer {
  player_id: string;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  position: string | null;
  team: string | null;
  injury_status: string | null;
  fantasy_positions: string[] | null;
  active: boolean;
  search_rank: number | null;
}

export function getNflState() {
  return sleeperGet<SleeperNflState>("/state/nfl");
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

// Large payload (~5MB, every NFL player Sleeper knows about). Sleeper's own
// guidance is to call this at most once a day, so this is only ever invoked
// from the daily player-sync cron, never from a request handler.
export function getAllPlayers() {
  return sleeperGet<Record<string, SleeperPlayer>>("/players/nfl", { cache: false });
}

import "server-only";

// sports.core.api.espn.com — a different ESPN API family again (same host
// used by lib/espn/depthCharts.ts's WR-slot investigation earlier this
// session). Confirmed live, unauthenticated: venue.indoor correctly
// treats retractable-roof stadiums (AT&T Stadium, Mercedes-Benz Stadium)
// as indoor, not just fully-enclosed domes — closed for the vast majority
// of real NFL games, a reasonable simplification since per-game roof-open/
// closed status isn't reliably available anywhere for free ahead of
// kickoff.
const TEAM_URL = (espnTeamId: number, seasonYear: number) =>
  `https://sports.core.api.espn.com/v2/sports/football/leagues/nfl/seasons/${seasonYear}/teams/${espnTeamId}?lang=en&region=us`;

interface EspnCoreTeamResponse {
  venue?: {
    indoor?: boolean;
    address?: { city?: string; state?: string };
  };
}

export interface EspnVenue {
  indoor: boolean;
  city: string;
  state: string | null;
}

export async function getTeamVenue(espnTeamId: number, seasonYear: number): Promise<EspnVenue | null> {
  const res = await fetch(TEAM_URL(espnTeamId, seasonYear), { cache: "no-store" });
  if (!res.ok) throw new Error(`ESPN team venue fetch failed for team ${espnTeamId}: ${res.status}`);
  const data = (await res.json()) as EspnCoreTeamResponse;
  const venue = data.venue;
  if (!venue || typeof venue.indoor !== "boolean" || !venue.address?.city) return null;
  return { indoor: venue.indoor, city: venue.address.city, state: venue.address.state ?? null };
}

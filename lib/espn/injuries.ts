import "server-only";

// A genuinely different host and API family from the fantasy league API
// (lm-api-reads/-writes), same family as lib/espn/news.ts (site.api.espn.com).
// Confirmed via a real unauthenticated call: no espn_s2/SWID needed, no
// query params — one request returns every team's current injury report
// for the whole league. This replaced Sportradar as the injury/practice
// signal source (see lib/signals/refresh.ts) after live-testing showed the
// Sportradar trial key had no access to the live 2026 season at all (only
// a frozen 2025 demo season) — this endpoint is free, unauthenticated, and
// confirmed live/current.
const INJURIES_URL = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/injuries";

// Real observed values (not exhaustive — treated as a passthrough string,
// same discipline as lib/espn/freeAgents.ts's `status` field, rather than a
// narrowed union that could silently drop a status ESPN adds later).
export type EspnInjuryStatus = string;

interface EspnInjuriesResponse {
  injuries?: Array<{
    injuries?: Array<{
      id?: string;
      status?: string;
      shortComment?: string;
      longComment?: string;
      date?: string;
      athlete?: {
        // No clean numeric id field on the athlete object at all (confirmed
        // via a real capture) — every link instead carries it embedded in
        // the URL, e.g. "https://www.espn.com/nfl/player/_/id/4686338/
        // josh-minkins". Extracted below via PLAYER_ID_PATTERN.
        links?: Array<{ href?: string }>;
      };
    }>;
  }>;
}

export interface EspnInjuryEntry {
  espnPlayerId: number;
  espnInjuryId: number;
  status: EspnInjuryStatus;
  comment: string | null;
  published: string;
}

const PLAYER_ID_PATTERN = /\/id\/(\d+)\//;

function extractEspnPlayerId(athleteLinks: Array<{ href?: string }> | undefined): number | null {
  for (const link of athleteLinks ?? []) {
    if (!link.href) continue;
    const match = link.href.match(PLAYER_ID_PATTERN);
    if (match) return Number(match[1]);
  }
  return null;
}

export async function getLeagueInjuries(): Promise<EspnInjuryEntry[]> {
  const res = await fetch(INJURIES_URL, { cache: "no-store" });
  if (!res.ok) throw new Error(`ESPN injuries fetch failed: ${res.status}`);
  const data = (await res.json()) as EspnInjuriesResponse;

  const entries: EspnInjuryEntry[] = [];
  for (const team of data.injuries ?? []) {
    for (const injury of team.injuries ?? []) {
      if (!injury.id || !injury.status || !injury.date) continue;
      const espnPlayerId = extractEspnPlayerId(injury.athlete?.links);
      if (espnPlayerId === null) continue;
      entries.push({
        espnPlayerId,
        espnInjuryId: Number(injury.id),
        status: injury.status,
        comment: injury.longComment ?? injury.shortComment ?? null,
        published: injury.date,
      });
    }
  }
  return entries;
}

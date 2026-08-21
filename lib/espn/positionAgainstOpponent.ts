// Confirmed via a real captured request against the user's own live
// league (not a generic template — an earlier capture hit
// leaguedefaults/{id} instead and was discarded as unconfirmed/unrelated
// game-format traffic, not this feature). The capture itself showed no
// Cookie header, but that turned out to be Chrome's HAR export stripping
// it by default, not the real request — a live unauthenticated call to
// this exact URL returned 401 when verified directly. This is
// league-scoped data behind the same auth as every other per-league read
// in lib/espn/client.ts, not public reference data.
import { buildEspnCookieHeader, type EspnAuth } from "@/lib/espn/client";

const BASE_URL = "https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl";

interface EspnOpponentRating {
  average: number;
  rank: number;
}

interface EspnPositionalRating {
  average: number;
  // Keyed by proTeamId (as a string) — confirmed empty ({}) pre-season on
  // a real capture, not missing; populates once games have actually been
  // played.
  ratingsByOpponent: Record<string, EspnOpponentRating>;
}

interface EspnPositionAgainstOpponentResponse {
  positionAgainstOpponent?: {
    // Keyed by defaultPositionId (as a string) — confirmed against a real
    // capture: keys "1","2","3","4","5","16" matched
    // lib/espn/client.ts's POSITION_MAP exactly, not lineupSlotId (which
    // uses a different numbering for the same positions).
    positionalRatings?: Record<string, EspnPositionalRating>;
  };
}

export interface PositionMatchupRating {
  // Points/game this position allows against this specific opponent.
  average: number;
  // 1 = toughest matchup (allows the fewest points), higher = easier.
  rank: number;
}

// defaultPositionId (string key) -> proTeamId -> rating. Reuses
// lib/espn/client.ts's own POSITION_MAP numbering deliberately — callers
// already have a player's defaultPositionId-derived position label and can
// go straight from there rather than this file inventing a second
// position-id scheme.
export type PositionAgainstOpponent = Map<string, Map<number, PositionMatchupRating>>;

export async function getEspnPositionAgainstOpponent(
  leagueId: string,
  seasonYear: number,
  auth: EspnAuth
): Promise<PositionAgainstOpponent> {
  const res = await fetch(
    `${BASE_URL}/seasons/${seasonYear}/segments/0/leagues/${leagueId}?view=mPositionalRatingsStats`,
    {
      next: { revalidate: 3600 },
      headers: { Cookie: buildEspnCookieHeader(auth) },
    }
  );
  if (!res.ok) {
    throw new Error(`ESPN position-against-opponent fetch failed: ${res.status}`);
  }
  const data = (await res.json()) as EspnPositionAgainstOpponentResponse;

  const result: PositionAgainstOpponent = new Map();
  for (const [positionId, rating] of Object.entries(data.positionAgainstOpponent?.positionalRatings ?? {})) {
    const byOpponent = new Map<number, PositionMatchupRating>();
    for (const [proTeamIdStr, opponentRating] of Object.entries(rating.ratingsByOpponent ?? {})) {
      byOpponent.set(Number(proTeamIdStr), { average: opponentRating.average, rank: opponentRating.rank });
    }
    result.set(positionId, byOpponent);
  }
  return result;
}

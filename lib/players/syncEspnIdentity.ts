import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { espnProTeamIdToSleeperAbbr } from "@/lib/espn/proTeams";
import { buildNameTeamIndex, lookupByNameTeam } from "@/lib/players/nameMatch";
import { fetchPlayersByTeams } from "@/lib/players/fetchPlayersByTeams";
import { mapWithConcurrency } from "@/lib/concurrency";

// Confirmed via a real captured request (the user's own browser session,
// "Players" page filtered to All): no leagueId in the path, no cookies
// sent, 200 OK, 2,627 players returned in one call. This is ESPN's
// global players list, independent of any specific league — the missing
// piece for a persisted sleeper_player_id <-> espn_player_id mapping,
// which previously only ever existed transiently, derived per-request
// from whichever real league's roster/free-agent read happened to
// return a given player.
const PLAYERS_URL_BASE = "https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons";

// defaultPositionId 16 = D/ST (team defense) — confirmed live: exactly 32
// entries carried this id in a real capture, one per NFL team.
const DST_POSITION_ID = 16;

interface EspnGlobalPlayer {
  id: number;
  fullName: string;
  proTeamId: number;
  defaultPositionId: number;
  ownership?: { percentOwned?: number };
}

async function fetchAllEspnPlayers(seasonYear: number): Promise<EspnGlobalPlayer[]> {
  const url = `${PLAYERS_URL_BASE}/${seasonYear}/players?scoringPeriodId=0&view=players_wl`;
  const res = await fetch(url, {
    cache: "no-store",
    headers: {
      accept: "application/json",
      "x-fantasy-filter": JSON.stringify({ filterActive: { value: true } }),
    },
  });
  if (!res.ok) throw new Error(`ESPN global players fetch failed: ${res.status}`);
  return (await res.json()) as EspnGlobalPlayer[];
}

export interface SyncEspnIdentityResult {
  espnPlayersFetched: number;
  matched: number;
}

// Matches ESPN's global player list against our own Sleeper-sourced
// `players` table by name+team, the same buildNameTeamIndex/
// lookupByNameTeam every other matcher in this codebase already uses —
// and persists the result, so every other consumer (recommendation
// generation, news fetching) can read a stable espn_player_id straight
// off the players table instead of re-deriving it per-request.
export async function syncEspnIdentity(
  admin: ReturnType<typeof createAdminClient>,
  seasonYear: number
): Promise<SyncEspnIdentityResult> {
  const espnPlayers = await fetchAllEspnPlayers(seasonYear);

  const teams = [...new Set(espnPlayers.map((p) => espnProTeamIdToSleeperAbbr(p.proTeamId)).filter((t): t is string => !!t))];
  const candidates = await fetchPlayersByTeams(admin, teams);
  const nameTeamIndex = buildNameTeamIndex(
    Object.fromEntries(candidates.map((c) => [c.sleeper_player_id, { full_name: c.full_name, team: c.nfl_team }]))
  );

  const toUpdate: Array<{ sleeperPlayerId: string; espnPlayerId: number; percentOwned: number | null }> = [];
  for (const espnPlayer of espnPlayers) {
    const team = espnProTeamIdToSleeperAbbr(espnPlayer.proTeamId);
    if (!team) continue; // free agent / no current team — ESPN's own id space has no roster context to match against
    // Team defenses can't be name-matched — ESPN calls it "Cleveland
    // Browns", Sleeper's cache keys D/ST directly by team abbreviation.
    // Same special case as every other ESPN<->Sleeper matcher in this
    // codebase (see computeTeamDecisions.ts's identical branch).
    const sleeperPlayerId =
      espnPlayer.defaultPositionId === DST_POSITION_ID ? team : lookupByNameTeam(nameTeamIndex, espnPlayer.fullName, team);
    if (!sleeperPlayerId) continue;
    toUpdate.push({ sleeperPlayerId, espnPlayerId: espnPlayer.id, percentOwned: espnPlayer.ownership?.percentOwned ?? null });
  }

  // Bounded concurrency, not one sequential await per row — same pattern
  // lib/concurrency.ts already exists for (autopilot-run's per-league
  // roster pre-fetch), avoiding ~2,000 fully-sequential round trips.
  const results = await mapWithConcurrency(toUpdate, 15, async (row) => {
    const { error } = await admin
      .from("players")
      .update({ espn_player_id: row.espnPlayerId, espn_percent_owned: row.percentOwned })
      .eq("sleeper_player_id", row.sleeperPlayerId);
    return !error;
  });
  const matched = results.filter(Boolean).length;

  return { espnPlayersFetched: espnPlayers.length, matched };
}

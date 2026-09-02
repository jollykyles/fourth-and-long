import "server-only";
import { espnProTeamIdToSleeperAbbr } from "@/lib/espn/proTeams";

// A genuinely different host from the fantasy league API (site.api.espn.com,
// same family as lib/espn/injuries.ts/news.ts) — ESPN's "core" team API.
// Confirmed live: this numeric team id is the SAME numbering
// lib/espn/proTeams.ts's ESPN_PRO_TEAM_ID_TO_ABBR already uses for the
// fantasy proTeamId field (spot-checked WSH=28, JAX=30, LAR=14, LAC=24 —
// all match exactly), so allEspnProTeamIds() is reused directly rather
// than building a second id table.
const TEAM_URL = (espnTeamId: number) => `https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/${espnTeamId}`;

interface EspnTeamResponse {
  team?: {
    record?: {
      items?: Array<{
        type?: string;
        summary?: string;
        stats?: Array<{ name?: string; value?: number }>;
      }>;
    };
  };
}

export interface TeamRecordStats {
  // "W-L" or "W-L-T" — ESPN's own formatted summary, not recomputed here.
  summary: string;
  avgPointsFor: number | null;
  avgPointsAgainst: number | null;
  differential: number | null;
  gamesPlayed: number | null;
}

function statValue(stats: Array<{ name?: string; value?: number }> | undefined, name: string): number | null {
  const entry = stats?.find((s) => s.name === name);
  return entry?.value ?? null;
}

// Real season-to-date record + scoring average for one team, for the
// Survivor Pool advisor's per-game analysis (lib/claude/survivorPrompts.ts)
// — this codebase's fantasy decision engine has no equivalent need for
// team-level (not player-level) strength, so nothing existing covers this.
export async function getTeamRecordStats(espnTeamId: number): Promise<TeamRecordStats | null> {
  const res = await fetch(TEAM_URL(espnTeamId), { cache: "no-store" });
  if (!res.ok) throw new Error(`ESPN team stats fetch failed for team ${espnTeamId}: ${res.status}`);
  const data = (await res.json()) as EspnTeamResponse;

  // "total" is the real season-to-date record across every game played —
  // confirmed live, distinct from "home"/"road" splits ESPN also returns
  // in the same items array.
  const total = data.team?.record?.items?.find((item) => item.type === "total");
  if (!total?.summary) return null;

  return {
    summary: total.summary,
    avgPointsFor: statValue(total.stats, "avgPointsFor"),
    avgPointsAgainst: statValue(total.stats, "avgPointsAgainst"),
    differential: statValue(total.stats, "differential"),
    gamesPlayed: statValue(total.stats, "gamesPlayed"),
  };
}

// Fetches every real NFL team's record/scoring stats in one batch, keyed
// by Sleeper-convention abbreviation (matching every other team-keyed
// table in this codebase — team_week_odds, game_weather, etc.). Best-
// effort per team: one team's fetch failing (a real 404/500) doesn't take
// down the whole batch, matching this codebase's established pattern for
// informational, non-critical enrichment.
export async function getAllTeamRecordStats(espnTeamIds: number[]): Promise<Map<string, TeamRecordStats>> {
  const results = await Promise.all(
    espnTeamIds.map(async (id) => {
      const abbr = espnProTeamIdToSleeperAbbr(id);
      if (!abbr) return null;
      try {
        const stats = await getTeamRecordStats(id);
        return stats ? ([abbr, stats] as const) : null;
      } catch {
        return null;
      }
    })
  );
  return new Map(results.filter((r): r is readonly [string, TeamRecordStats] => r !== null));
}

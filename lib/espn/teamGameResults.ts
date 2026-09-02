import "server-only";
import { espnProTeamIdToSleeperAbbr } from "@/lib/espn/proTeams";

// A genuinely different endpoint from lib/espn/proTeamSchedules.ts (which
// gives the future schedule but no scores at all — confirmed live, that
// endpoint's game objects have no score field). This one (ESPN's public
// team-schedule page API) carries real final scores for completed games,
// confirmed live against a real team.
const TEAM_SCHEDULE_URL = (espnTeamId: number) => `https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/${espnTeamId}/schedule`;

interface EspnScheduleResponse {
  events?: Array<{
    week?: { number?: number };
    seasonType?: { type?: number }; // 1=preseason, 2=regular, 3=postseason — confirmed live
    competitions?: Array<{
      status?: { type?: { name?: string } };
      competitors?: Array<{
        homeAway?: "home" | "away";
        score?: { value?: number };
        team?: { id?: string };
      }>;
    }>;
  }>;
}

export interface TeamGameResult {
  week: number;
  opponent: string; // Sleeper-convention abbreviation
  ownScore: number;
  opponentScore: number;
  isHome: boolean;
}

// Real, completed REGULAR-SEASON games only for one team — deliberately
// excludes preseason (backups play, not representative of real team
// strength) and anything not yet final. Used by
// lib/survivor/computeSRS.ts to build real strength-of-schedule-adjusted
// ratings instead of the raw, unadjusted point-differential this feature
// started with.
export async function getTeamGameResults(espnTeamId: number): Promise<TeamGameResult[]> {
  const res = await fetch(TEAM_SCHEDULE_URL(espnTeamId), { cache: "no-store" });
  if (!res.ok) throw new Error(`ESPN team schedule fetch failed for team ${espnTeamId}: ${res.status}`);
  const data = (await res.json()) as EspnScheduleResponse;

  const results: TeamGameResult[] = [];
  for (const event of data.events ?? []) {
    if (event.seasonType?.type !== 2) continue;
    const competition = event.competitions?.[0];
    if (!competition || competition.status?.type?.name !== "STATUS_FINAL") continue;
    const week = event.week?.number;
    if (week === undefined) continue;

    const own = competition.competitors?.find((c) => Number(c.team?.id) === espnTeamId);
    const opp = competition.competitors?.find((c) => Number(c.team?.id) !== espnTeamId);
    if (!own || !opp || own.score?.value === undefined || opp.score?.value === undefined || !opp.team?.id) continue;

    const opponentAbbr = espnProTeamIdToSleeperAbbr(Number(opp.team.id));
    if (!opponentAbbr) continue;

    results.push({
      week,
      opponent: opponentAbbr,
      ownScore: own.score.value,
      opponentScore: opp.score.value,
      isHome: own.homeAway === "home",
    });
  }
  return results;
}

// Best-effort per team, matching lib/espn/teamStats.ts's own established
// pattern — one team's fetch failing doesn't take down the whole batch.
export async function getAllTeamGameResults(espnTeamIds: number[]): Promise<Map<string, TeamGameResult[]>> {
  const results = await Promise.all(
    espnTeamIds.map(async (id) => {
      const abbr = espnProTeamIdToSleeperAbbr(id);
      if (!abbr) return null;
      try {
        return [abbr, await getTeamGameResults(id)] as const;
      } catch {
        return [abbr, []] as const;
      }
    })
  );
  return new Map(results.filter((r): r is readonly [string, TeamGameResult[]] => r !== null));
}

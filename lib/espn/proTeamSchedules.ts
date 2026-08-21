// Confirmed via a real captured request: no auth, no leagueId — this is
// public, season-wide reference data (same host, but a different, simpler
// path than the per-league endpoints in lib/espn/client.ts). Two real
// captures agreed on the exact same shape independently, taken from
// different flows (a free-agent add and a drop), so this isn't a
// one-off — settings.proTeams[].byeWeek and
// settings.proTeams[].proGamesByScoringPeriod are stable fields.
const BASE_URL = "https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl";

interface EspnProGame {
  homeProTeamId: number;
  awayProTeamId: number;
  date: number; // epoch ms
  id: number;
}

interface EspnProTeamScheduleEntry {
  id: number;
  abbrev: string;
  byeWeek?: number;
  // Keyed by scoringPeriodId (as a string) — a bye week's key is simply
  // absent, confirmed directly: San Francisco's real 2026 schedule (byeWeek
  // 8) has no "8" key in this map at all, not an empty array.
  proGamesByScoringPeriod?: Record<string, EspnProGame[]>;
}

interface EspnProTeamSchedulesResponse {
  settings?: { proTeams?: EspnProTeamScheduleEntry[] };
}

export interface WeeklyOpponent {
  opponentProTeamId: number;
  isHome: boolean;
  kickoffMs: number;
}

export interface EspnProTeamSchedules {
  // null when ESPN hasn't published a bye week for that team yet (very
  // early in the offseason) — never guessed as "no bye."
  byeWeekByProTeamId: Map<number, number>;
  // proTeamId -> scoringPeriodId -> that week's opponent. A team on bye
  // that week simply has no entry for it, same as ESPN's own source data.
  opponentByProTeamId: Map<number, Map<number, WeeklyOpponent>>;
}

// Public, unauthenticated, and effectively static within a season (a full
// slate of NFL games rarely if ever moves once published) — safe to
// revalidate hourly rather than fetching fresh on every roster read the
// way this project's per-league, rapidly-changing ESPN calls have to.
export async function getEspnProTeamSchedules(seasonYear: number): Promise<EspnProTeamSchedules> {
  const res = await fetch(`${BASE_URL}/seasons/${seasonYear}?view=proTeamSchedules_wl`, {
    next: { revalidate: 3600 },
  });
  if (!res.ok) {
    throw new Error(`ESPN pro team schedule fetch failed: ${res.status}`);
  }
  const data = (await res.json()) as EspnProTeamSchedulesResponse;

  const byeWeekByProTeamId = new Map<number, number>();
  const opponentByProTeamId = new Map<number, Map<number, WeeklyOpponent>>();

  for (const team of data.settings?.proTeams ?? []) {
    if (team.byeWeek !== undefined) byeWeekByProTeamId.set(team.id, team.byeWeek);

    const opponentsThisTeam = new Map<number, WeeklyOpponent>();
    for (const [scoringPeriodIdStr, games] of Object.entries(team.proGamesByScoringPeriod ?? {})) {
      const game = games[0];
      if (!game) continue;
      const isHome = game.homeProTeamId === team.id;
      const opponentProTeamId = isHome ? game.awayProTeamId : game.homeProTeamId;
      opponentsThisTeam.set(Number(scoringPeriodIdStr), { opponentProTeamId, isHome, kickoffMs: game.date });
    }
    opponentByProTeamId.set(team.id, opponentsThisTeam);
  }

  return { byeWeekByProTeamId, opponentByProTeamId };
}

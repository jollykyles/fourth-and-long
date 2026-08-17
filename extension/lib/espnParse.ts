// Parses ESPN's real intercepted mRoster/mTeam response — confirmed against
// a real authenticated session's actual response (see project notes): host,
// view params, and every field path here match what was actually observed,
// not assumed. Mirrors the web app's lib/espn/client.ts + lib/espn/proTeams.ts,
// reimplemented standalone since the extension is a separate build.

const POSITION_MAP: Record<number, string> = { 1: "QB", 2: "RB", 3: "WR", 4: "TE", 5: "K", 16: "D/ST" };

const PRO_TEAM_ID_TO_ABBR: Record<number, string> = {
  0: "FA", 1: "ATL", 2: "BUF", 3: "CHI", 4: "CIN", 5: "CLE", 6: "DAL", 7: "DEN", 8: "DET", 9: "GB",
  10: "TEN", 11: "IND", 12: "KC", 13: "LV", 14: "LAR", 15: "MIA", 16: "MIN", 17: "NE", 18: "NO",
  19: "NYG", 20: "NYJ", 21: "PHI", 22: "ARI", 23: "PIT", 24: "LAC", 25: "SF", 26: "SEA", 27: "TB",
  28: "WSH", 29: "CAR", 30: "JAX", 33: "BAL", 34: "HOU",
};
const ESPN_TO_SLEEPER_ABBR: Record<string, string> = { WSH: "WAS" };

function proTeamIdToAbbr(id: number): string | null {
  const abbr = PRO_TEAM_ID_TO_ABBR[id];
  if (!abbr || abbr === "FA") return null;
  return ESPN_TO_SLEEPER_ABBR[abbr] ?? abbr;
}

const BENCH_SLOT_IDS = new Set([20, 21]);

export interface EspnParsedPlayer {
  name: string;
  position: string;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
}

interface EspnRosterResponse {
  teams: Array<{
    id: number;
    name: string;
    roster?: {
      entries: Array<{
        lineupSlotId: number;
        playerPoolEntry: {
          player: {
            fullName: string;
            defaultPositionId: number;
            proTeamId: number;
            injuryStatus?: string;
          };
        };
      }>;
    };
  }>;
}

export function parseEspnRoster(data: EspnRosterResponse, teamId: number): EspnParsedPlayer[] | null {
  const team = data.teams?.find((t) => t.id === teamId);
  if (!team?.roster) return null;

  return team.roster.entries.map((entry) => {
    const player = entry.playerPoolEntry.player;
    const status = player.injuryStatus;
    return {
      name: player.fullName,
      position: POSITION_MAP[player.defaultPositionId] ?? `POS_${player.defaultPositionId}`,
      team: proTeamIdToAbbr(player.proTeamId),
      injuryStatus: status && status !== "ACTIVE" ? status : null,
      isStarter: !BENCH_SLOT_IDS.has(entry.lineupSlotId),
    };
  });
}

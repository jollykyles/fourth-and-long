import "server-only";
import { POSITION_MAP } from "@/lib/espn/client";
import { espnProTeamIdToSleeperAbbr } from "@/lib/espn/proTeams";
import type { EspnProTeamSchedules } from "@/lib/espn/proTeamSchedules";
import type { PositionAgainstOpponent, PositionMatchupRating } from "@/lib/espn/positionAgainstOpponent";

// Shared by lib/autopilot/computeTeamDecisions.ts and app/api/leagues/[id]/
// roster/route.ts — both need the identical bye-week-override and
// weekly-matchup logic against the same two ESPN fetches, and drifting
// those two copies apart was the actual risk being guarded against here,
// not a hypothetical.
const DEFAULT_POSITION_ID_BY_LABEL = new Map(Object.entries(POSITION_MAP).map(([id, label]) => [label, Number(id)]));

// schedules.byeWeekByProTeamId is authoritative (ESPN's own explicit
// per-team bye week, confirmed on a real capture) — prefer it over
// lib/espn/client.ts's own onBye, which infers a bye from an empty
// projection entry and only works for the CURRENT scoring period. Falls
// back to that proxy only if the schedule fetch itself failed.
export function resolveOnBye(
  proTeamId: number,
  scoringPeriodId: number,
  schedules: EspnProTeamSchedules | null,
  fallbackOnBye: boolean
): boolean {
  const byeWeek = schedules?.byeWeekByProTeamId.get(proTeamId);
  if (byeWeek !== undefined) return byeWeek === scoringPeriodId;
  return fallbackOnBye;
}

export interface PlayerMatchup {
  espnPlayerId: number;
  opponentAbbr: string | null;
  isHome: boolean;
  // null when ESPN hasn't populated positionAgainstOpponent yet (e.g.
  // preseason, confirmed empty on a real capture) or there's no game this
  // week (bye) — not the same as a real 0.
  rating: PositionMatchupRating | null;
}

export function buildPlayerMatchup(
  player: { espnPlayerId: number; proTeamId: number; position: string | null },
  scoringPeriodId: number,
  schedules: EspnProTeamSchedules | null,
  positionAgainstOpponent: PositionAgainstOpponent | null
): PlayerMatchup {
  const weeklyOpponent = schedules?.opponentByProTeamId.get(player.proTeamId)?.get(scoringPeriodId) ?? null;
  const defaultPositionId = DEFAULT_POSITION_ID_BY_LABEL.get(player.position ?? "");
  const rating =
    weeklyOpponent && defaultPositionId !== undefined
      ? (positionAgainstOpponent?.get(String(defaultPositionId))?.get(weeklyOpponent.opponentProTeamId) ?? null)
      : null;
  return {
    espnPlayerId: player.espnPlayerId,
    opponentAbbr: weeklyOpponent ? espnProTeamIdToSleeperAbbr(weeklyOpponent.opponentProTeamId) : null,
    isHome: weeklyOpponent?.isHome ?? false,
    rating,
  };
}

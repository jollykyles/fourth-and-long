import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getNflState } from "@/lib/sleeper/client";
import { scorePlayerAmbiguity } from "@/lib/signals/ambiguity";

export interface CloseCallResult {
  closeCallIds: Set<string>;
  signalsSeason: string | null;
  signalsWeek: number | null;
}

// Shared by the web dashboard's roster route and the extension's
// roster-flags route — given a set of already-resolved sleeper_player_ids,
// flags which ones are a genuine close call this week. Only ever flags
// anything for the live current NFL regular-season week: signals only get
// populated going forward from today, so there's nothing meaningful to
// score outside that window (a past season, or before the season starts).
// `season`, if passed, additionally requires the caller's own notion of
// "current season" (e.g. a connected league's season) to match — used by
// the roster route, which can be viewing a past season on purpose.
export async function computeCloseCallFlags(
  players: Array<{ sleeperPlayerId: string | null; position: string | null }>,
  options?: { season?: string }
): Promise<CloseCallResult> {
  const empty: CloseCallResult = { closeCallIds: new Set(), signalsSeason: null, signalsWeek: null };

  const resolvedIds = players.map((p) => p.sleeperPlayerId).filter((id): id is string => id !== null);
  if (resolvedIds.length === 0) return empty;

  const nflState = await getNflState();
  if (nflState.season_type !== "regular") return empty;
  if (options?.season && options.season !== nflState.season) return empty;

  const admin = createAdminClient();
  const { data: signalRows } = await admin
    .from("player_weekly_signals")
    .select("sleeper_player_id, practice_wed, practice_thu, practice_fri, game_status, snap_pct, snap_pct_prev_avg")
    .eq("season", nflState.season)
    .eq("week", nflState.week)
    .in("sleeper_player_id", resolvedIds);

  const positionById = new Map(players.map((p) => [p.sleeperPlayerId, p.position]));
  const closeCallIds = new Set<string>();
  for (const row of signalRows ?? []) {
    const ambiguity = scorePlayerAmbiguity({
      playerId: row.sleeper_player_id,
      position: positionById.get(row.sleeper_player_id) ?? "",
      practiceWed: row.practice_wed,
      practiceThu: row.practice_thu,
      practiceFri: row.practice_fri,
      gameStatus: row.game_status,
      snapPct: row.snap_pct,
      snapPctPrevAvg: row.snap_pct_prev_avg,
    });
    if (ambiguity.isCloseCall) closeCallIds.add(row.sleeper_player_id);
  }

  return { closeCallIds, signalsSeason: nflState.season, signalsWeek: nflState.week };
}

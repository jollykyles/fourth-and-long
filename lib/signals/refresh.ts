import "server-only";
import { fetchWeeklyInjuries, type PracticeStatus, type GameStatus } from "@/lib/signals/sportradar";
import { matchSignalsToSleeperIds } from "@/lib/signals/match-player";
import { fetchSeasonSnapCounts, trailingSnapShareAverage, type SnapCountSignal } from "@/lib/signals/nflverse";
import { computeSignalHash } from "@/lib/signals/hash";
import { diffSignalEvents, writeSignalEvents, type SignalSnapshot } from "@/lib/signals/playerSignalEvents";
import { createAdminClient } from "@/lib/supabase/admin";
import { withRetry } from "@/lib/supabase/withRetry";

type SeasonType = "PRE" | "REG" | "PST";
type PracticeDayColumn = "practice_wed" | "practice_thu" | "practice_fri";

// NFL practice reports are filed Wed/Thu/Fri of a normal game week — this
// picks which day-column a call landed on so repeated Wed/Thu/Fri runs
// accumulate the week's practice trend instead of each overwriting the last.
// Any other day (this cron only ever meaningfully runs Tue-Fri per the plan)
// updates game_status/snap data but leaves all three day columns untouched.
function currentPracticeDayColumn(now: Date): PracticeDayColumn | null {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" }).format(now);
  if (day === "Wed") return "practice_wed";
  if (day === "Thu") return "practice_thu";
  if (day === "Fri") return "practice_fri";
  return null;
}

function currentWeekSnapPct(
  history: SnapCountSignal[],
  playerName: string,
  team: string,
  week: number
): number | null {
  const row = history.find((s) => s.playerName === playerName && s.team === team && s.week === week);
  return row?.offenseSnapPct ?? null;
}

export interface RefreshResult {
  candidatesFromSportradar: number;
  matched: number;
  unmatched: number;
  written: number;
  dayColumnWritten: PracticeDayColumn | null;
}

/**
 * Pulls the current week's Sportradar injury/practice report + nflverse
 * snap-count trend, matches both to our cached Sleeper player ids, and
 * upserts one row per matched player into player_weekly_signals — merging
 * with whatever's already on file so day columns accumulate across separate
 * Wed/Thu/Fri cron runs instead of clobbering each other.
 */
export async function refreshWeeklySignals(params: {
  seasonYear: number;
  seasonType: SeasonType;
  week: number;
  sportradarApiKey: string;
  sportradarAccessLevel: "trial" | "production";
  now?: Date;
}): Promise<RefreshResult> {
  const admin = createAdminClient();
  const dayColumn = currentPracticeDayColumn(params.now ?? new Date());
  const season = String(params.seasonYear);

  // nflverse only publishes a season's snap-count file once there's
  // meaningful regular-season data to put in it — confirmed a genuine 404
  // for the current season this early (preseason, no games with real
  // counts yet), not a transient failure. Injury/practice data alone is
  // still real and worth having, so a missing snap-count file degrades to
  // null snap_pct fields instead of failing the whole refresh.
  const [injuries, snapHistory] = await Promise.all([
    fetchWeeklyInjuries({
      apiKey: params.sportradarApiKey,
      accessLevel: params.sportradarAccessLevel,
      seasonYear: params.seasonYear,
      seasonType: params.seasonType,
      week: params.week,
    }),
    fetchSeasonSnapCounts(params.seasonYear).catch(() => []),
  ]);

  // PostgREST caps a single select at its configured max rows (1000 by
  // default) regardless of an explicit .range() — the ~12k-row players
  // table silently truncates to the first page without paging through it,
  // which was confirmed to break matching almost entirely before this fix.
  const cachedPlayers: { sleeper_player_id: string; full_name: string | null; nfl_team: string | null }[] = [];
  const PAGE_SIZE = 1000;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    // See lib/supabase/withRetry.ts — ~12k players paginated at 1000/page
    // is the exact shape (many sequential requests to the same host) that
    // reproduced a transient connection-pool failure in testing.
    const { data, error } = await withRetry(() =>
      admin
        .from("players")
        .select("sleeper_player_id, full_name, nfl_team")
        .range(offset, offset + PAGE_SIZE - 1)
    );
    if (error) throw new Error(`Couldn't load cached players: ${error.message}`);
    if (!data || data.length === 0) break;
    cachedPlayers.push(...data);
    if (data.length < PAGE_SIZE) break;
  }

  const playerIndex: Record<string, { full_name: string | null; team: string | null }> = {};
  for (const p of cachedPlayers) {
    playerIndex[p.sleeper_player_id] = { full_name: p.full_name, team: p.nfl_team };
  }
  const matches = matchSignalsToSleeperIds(injuries, playerIndex);
  const matchedResults = matches.filter(
    (m): m is { signal: (typeof matches)[number]["signal"]; sleeperPlayerId: string } => m.sleeperPlayerId !== null
  );

  const { data: existingRows } = await admin
    .from("player_weekly_signals")
    .select("sleeper_player_id, practice_wed, practice_thu, practice_fri, game_status, snap_pct, snap_pct_prev_avg")
    .eq("season", season)
    .eq("season_type", params.seasonType)
    .eq("week", params.week);
  const existingByPlayer = new Map((existingRows ?? []).map((r) => [r.sleeper_player_id, r]));

  // Populated alongside `rows` below — one player's diffSignalEvents call
  // per iteration, flattened here rather than a second pass over
  // matchedResults, since both need the exact same existing/merged values.
  const signalEvents: ReturnType<typeof diffSignalEvents> = [];

  const rows = matchedResults.map(({ signal, sleeperPlayerId }) => {
    const existing = existingByPlayer.get(sleeperPlayerId);
    const merged: Record<PracticeDayColumn, PracticeStatus> = {
      practice_wed: (existing?.practice_wed as PracticeStatus) ?? null,
      practice_thu: (existing?.practice_thu as PracticeStatus) ?? null,
      practice_fri: (existing?.practice_fri as PracticeStatus) ?? null,
    };
    if (dayColumn) merged[dayColumn] = signal.practiceStatus;

    const snapPct = currentWeekSnapPct(snapHistory, signal.fullName, signal.team, params.week);
    const snapPctPrevAvg = trailingSnapShareAverage(snapHistory, signal.fullName, signal.team, params.week);

    const signalHash = computeSignalHash({
      practiceWed: merged.practice_wed,
      practiceThu: merged.practice_thu,
      practiceFri: merged.practice_fri,
      gameStatus: signal.gameStatus as GameStatus,
      snapPct,
      snapPctPrevAvg,
    });

    if (existing) {
      const previousSnapshot: SignalSnapshot = {
        practiceWed: existing.practice_wed as PracticeStatus,
        practiceThu: existing.practice_thu as PracticeStatus,
        practiceFri: existing.practice_fri as PracticeStatus,
        gameStatus: existing.game_status as GameStatus,
        snapPct: existing.snap_pct,
        snapPctPrevAvg: existing.snap_pct_prev_avg,
      };
      const currentSnapshot: SignalSnapshot = {
        practiceWed: merged.practice_wed,
        practiceThu: merged.practice_thu,
        practiceFri: merged.practice_fri,
        gameStatus: signal.gameStatus as GameStatus,
        snapPct,
        snapPctPrevAvg,
      };
      signalEvents.push(
        ...diffSignalEvents(
          { sleeperPlayerId, season, seasonType: params.seasonType, week: params.week },
          previousSnapshot,
          currentSnapshot
        )
      );
    }

    return {
      sleeper_player_id: sleeperPlayerId,
      season,
      season_type: params.seasonType,
      week: params.week,
      ...merged,
      game_status: signal.gameStatus,
      snap_pct: snapPct,
      snap_pct_prev_avg: snapPctPrevAvg,
      source: "sportradar+nflverse",
      signal_hash: signalHash,
      fetched_at: new Date().toISOString(),
    };
  });

  let written = 0;
  if (rows.length > 0) {
    const { error: upsertErr, count } = await admin
      .from("player_weekly_signals")
      .upsert(rows, { onConflict: "sleeper_player_id,season,season_type,week", count: "exact" });
    if (upsertErr) throw new Error(`Couldn't write signals: ${upsertErr.message}`);
    written = count ?? rows.length;
  }
  await writeSignalEvents(signalEvents);

  return {
    candidatesFromSportradar: injuries.length,
    matched: matchedResults.length,
    unmatched: matches.length - matchedResults.length,
    written,
    dayColumnWritten: dayColumn,
  };
}

import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { scorePlayerAmbiguity } from "@/lib/signals/ambiguity";
import type { PracticeStatus, GameStatus } from "@/lib/signals/sportradar";

// Same threshold scorePlayerAmbiguity already uses to decide a snap-share
// swing is real, reused here instead of picking a second number — so
// "logged as an event" and "counted as a close call" never disagree about
// what counts as meaningful.
const SNAP_SHARE_SWING_THRESHOLD = 0.15;

export type SignalMetric = "practice_wed" | "practice_thu" | "practice_fri" | "game_status" | "snap_pct" | "close_call";

export interface SignalSnapshot {
  practiceWed: PracticeStatus;
  practiceThu: PracticeStatus;
  practiceFri: PracticeStatus;
  gameStatus: GameStatus;
  snapPct: number | null;
  snapPctPrevAvg: number | null;
}

interface SignalEventRow {
  sleeper_player_id: string;
  season: string;
  season_type: string;
  week: number;
  metric: SignalMetric;
  previous_value: string | null;
  new_value: string;
}

// previous === undefined means no player_weekly_signals row existed for
// this player this week before this run — nothing real to have changed
// from, so nothing logs. That's different from previous having a field
// that's simply null (e.g. a player with no snap data yet): once a row
// exists, a later real change on top of it is a genuine event.
//
// position isn't threaded in from refresh.ts's caller because
// scorePlayerAmbiguity doesn't actually read it (it's part of a shared
// input shape also used by findRosterTimeshares, a different, roster-level
// check this doesn't replicate) — passing "" here doesn't change the result.
export function diffSignalEvents(
  context: { sleeperPlayerId: string; season: string; seasonType: string; week: number },
  previous: SignalSnapshot | undefined,
  current: SignalSnapshot
): SignalEventRow[] {
  if (!previous) return [];

  const events: SignalEventRow[] = [];
  const base = {
    sleeper_player_id: context.sleeperPlayerId,
    season: context.season,
    season_type: context.seasonType,
    week: context.week,
  };

  function logIfChanged(metric: SignalMetric, prevValue: string | null, newValue: string | null) {
    if (newValue === null || prevValue === newValue) return;
    events.push({ ...base, metric, previous_value: prevValue, new_value: newValue });
  }

  logIfChanged("practice_wed", previous.practiceWed, current.practiceWed);
  logIfChanged("practice_thu", previous.practiceThu, current.practiceThu);
  logIfChanged("practice_fri", previous.practiceFri, current.practiceFri);
  logIfChanged("game_status", previous.gameStatus, current.gameStatus);

  if (
    previous.snapPct !== null &&
    current.snapPct !== null &&
    Math.abs(current.snapPct - previous.snapPct) >= SNAP_SHARE_SWING_THRESHOLD
  ) {
    events.push({ ...base, metric: "snap_pct", previous_value: String(previous.snapPct), new_value: String(current.snapPct) });
  }

  const ambiguityInput = (s: SignalSnapshot) => ({
    playerId: context.sleeperPlayerId,
    position: "",
    practiceWed: s.practiceWed,
    practiceThu: s.practiceThu,
    practiceFri: s.practiceFri,
    gameStatus: s.gameStatus,
    snapPct: s.snapPct,
    snapPctPrevAvg: s.snapPctPrevAvg,
  });
  const wasCloseCall = scorePlayerAmbiguity(ambiguityInput(previous)).isCloseCall;
  const isCloseCall = scorePlayerAmbiguity(ambiguityInput(current)).isCloseCall;
  if (wasCloseCall !== isCloseCall) {
    events.push({ ...base, metric: "close_call", previous_value: String(wasCloseCall), new_value: String(isCloseCall) });
  }

  return events;
}

// Best-effort — history logging is an enrichment layer on top of the real
// signals write in refresh.ts, never allowed to fail that write.
export async function writeSignalEvents(events: SignalEventRow[]): Promise<void> {
  if (events.length === 0) return;
  const admin = createAdminClient();
  const { error } = await admin.from("player_signal_events").insert(events);
  if (error) console.error("Couldn't write player_signal_events:", error.message);
}

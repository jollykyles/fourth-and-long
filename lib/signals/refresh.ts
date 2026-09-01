import "server-only";
import { getLeagueInjuries } from "@/lib/espn/injuries";
import { fetchSeasonSnapCounts, trailingSnapShareAverage, type SnapCountSignal } from "@/lib/signals/nflverse";
import { fetchWeeklyUsageStats } from "@/lib/signals/usageStats";
import { buildNameTeamIndex, lookupByNameTeam, normalizeSportradarTeam } from "@/lib/players/nameMatch";
import { computeSignalHash } from "@/lib/signals/hash";
import { diffSignalEvents, writeSignalEvents, type SignalSnapshot } from "@/lib/signals/playerSignalEvents";
import { createAdminClient } from "@/lib/supabase/admin";
import { withRetry } from "@/lib/supabase/withRetry";
import type { GameStatus } from "@/lib/signals/ambiguity";

type SeasonType = "PRE" | "REG" | "PST";

// ESPN's own real, current status strings (confirmed via a live capture —
// "Active" | "Questionable" | "Doubtful" | "Out" | "Injured Reserve" |
// "Suspension" seen so far) collapsed into the same coarse enum the
// ambiguity heuristic and Claude prompt already speak in. "Active" (by far
// the most common value — over half of a real capture) means cleared/
// no current concern, not a trigger.
function normalizeGameStatus(raw: string): GameStatus {
  const s = raw.toLowerCase();
  if (s === "questionable") return "questionable";
  if (s === "doubtful") return "doubtful";
  if (s === "out" || s === "injured reserve" || s === "suspension") return "out";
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
  candidatesFromEspn: number;
  usageLinesFromSportradar: number;
  matched: number;
  unmatched: number;
  written: number;
}

/**
 * Pulls the current week's ESPN injury report + nflverse snap-count trend
 * + Sportradar target/red-zone-usage stats, matches all three to our
 * cached Sleeper player ids (injuries by exact espn_player_id —
 * players.espn_player_id is populated by lib/players/syncEspnIdentity.ts;
 * snap counts and usage stats by name+team, neither nflverse nor
 * Sportradar has an ESPN id), and upserts one row per matched player into
 * player_weekly_signals.
 */
export async function refreshWeeklySignals(params: {
  seasonYear: number;
  seasonType: SeasonType;
  week: number;
  // Optional — targets/redzone_touches (lib/signals/usageStats.ts) are a
  // genuine best-effort enrichment on top of the injury signal this
  // function otherwise always provides, not a hard dependency. Omitted
  // entirely, usage stats are just skipped (both fields stay null),
  // matching how a missing nflverse snap-count file already degrades
  // gracefully below rather than failing the whole refresh.
  sportradarApiKey?: string;
  sportradarAccessLevel?: "trial" | "production";
}): Promise<RefreshResult> {
  const admin = createAdminClient();
  const season = String(params.seasonYear);

  // nflverse only publishes a season's snap-count file once there's
  // meaningful regular-season data to put in it — confirmed a genuine 404
  // for the current season this early (preseason, no games with real
  // counts yet), not a transient failure. Injury data alone is still real
  // and worth having, so a missing snap-count file degrades to null
  // snap_pct fields instead of failing the whole refresh. Usage stats
  // degrade the same way — a real Sportradar call, but one bad response
  // (or no key configured) shouldn't take the whole injury refresh down.
  const [injuries, snapHistory, usageLines] = await Promise.all([
    getLeagueInjuries(),
    fetchSeasonSnapCounts(params.seasonYear).catch(() => []),
    params.sportradarApiKey && params.sportradarAccessLevel
      ? fetchWeeklyUsageStats({
          apiKey: params.sportradarApiKey,
          accessLevel: params.sportradarAccessLevel,
          seasonYear: params.seasonYear,
          seasonType: params.seasonType,
          week: params.week,
        }).catch(() => [])
      : Promise.resolve([]),
  ]);

  // PostgREST caps a single select at its configured max rows (1000 by
  // default) regardless of an explicit .range() — the ~12k-row players
  // table silently truncates to the first page without paging through it,
  // which was confirmed to break matching almost entirely before this fix.
  const cachedPlayers: { sleeper_player_id: string; full_name: string | null; nfl_team: string | null; espn_player_id: number | null }[] = [];
  const PAGE_SIZE = 1000;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    // See lib/supabase/withRetry.ts — ~12k players paginated at 1000/page
    // is the exact shape (many sequential requests to the same host) that
    // reproduced a transient connection-pool failure in testing.
    const { data, error } = await withRetry(() =>
      admin
        .from("players")
        .select("sleeper_player_id, full_name, nfl_team, espn_player_id")
        .range(offset, offset + PAGE_SIZE - 1)
    );
    if (error) throw new Error(`Couldn't load cached players: ${error.message}`);
    if (!data || data.length === 0) break;
    cachedPlayers.push(...data);
    if (data.length < PAGE_SIZE) break;
  }

  const sleeperIdByEspnId = new Map<number, string>();
  const playerById = new Map(cachedPlayers.map((p) => [p.sleeper_player_id, p]));
  for (const p of cachedPlayers) {
    if (p.espn_player_id !== null) sleeperIdByEspnId.set(p.espn_player_id, p.sleeper_player_id);
  }

  const injuryMatches = new Map(
    injuries
      .map((injury) => ({ injury, sleeperPlayerId: sleeperIdByEspnId.get(injury.espnPlayerId) ?? null }))
      .filter((m): m is { injury: (typeof injuries)[number]; sleeperPlayerId: string } => m.sleeperPlayerId !== null)
      .map((m) => [m.sleeperPlayerId, m.injury])
  );

  // Sportradar has no ESPN id crosswalk (a different provider), so this
  // one real match still has to go by name+team — same technique
  // preseasonStats.ts and the retired lib/signals/match-player.ts already
  // used for Sportradar-sourced data specifically.
  const nameTeamIndex = buildNameTeamIndex(
    Object.fromEntries(cachedPlayers.map((p) => [p.sleeper_player_id, { full_name: p.full_name, team: p.nfl_team }]))
  );
  const usageMatches = new Map<string, (typeof usageLines)[number]>();
  for (const line of usageLines) {
    const sleeperPlayerId = lookupByNameTeam(nameTeamIndex, line.name, normalizeSportradarTeam(line.team));
    if (sleeperPlayerId) usageMatches.set(sleeperPlayerId, line);
  }

  // Union, not intersection — most players who show up on the injury
  // report never touched the ball this week (nothing to report), and most
  // productive players never appear on an injury report at all. Either
  // source alone is enough to earn this player a row.
  const matchedIds = new Set([...injuryMatches.keys(), ...usageMatches.keys()]);

  const { data: existingRows } = await admin
    .from("player_weekly_signals")
    .select("sleeper_player_id, game_status, injury_note, snap_pct, snap_pct_prev_avg, targets, redzone_touches")
    .eq("season", season)
    .eq("season_type", params.seasonType)
    .eq("week", params.week);
  const existingByPlayer = new Map((existingRows ?? []).map((r) => [r.sleeper_player_id, r]));

  const signalEvents: ReturnType<typeof diffSignalEvents> = [];

  const rows = [...matchedIds].map((sleeperPlayerId) => {
    const player = playerById.get(sleeperPlayerId);
    const existing = existingByPlayer.get(sleeperPlayerId);
    const injury = injuryMatches.get(sleeperPlayerId);
    const usage = usageMatches.get(sleeperPlayerId);

    const gameStatus = injury ? normalizeGameStatus(injury.status) : null;
    const injuryNote = injury?.comment ?? null;
    const targets = usage ? usage.targets : null;
    const redzoneTouches = usage ? usage.redzoneTargets + usage.redzoneRushAttempts : null;

    const snapPct = player?.nfl_team ? currentWeekSnapPct(snapHistory, player.full_name ?? "", player.nfl_team, params.week) : null;
    const snapPctPrevAvg = player?.nfl_team
      ? trailingSnapShareAverage(snapHistory, player.full_name ?? "", player.nfl_team, params.week)
      : null;

    const signalHash = computeSignalHash({
      gameStatus,
      injuryNote,
      snapPct,
      snapPctPrevAvg,
      targets,
      redzoneTouches,
    });

    if (existing) {
      const previousSnapshot: SignalSnapshot = {
        gameStatus: existing.game_status as GameStatus,
        injuryNote: existing.injury_note,
        snapPct: existing.snap_pct,
        snapPctPrevAvg: existing.snap_pct_prev_avg,
        targets: existing.targets,
        redzoneTouches: existing.redzone_touches,
      };
      const currentSnapshot: SignalSnapshot = {
        gameStatus,
        injuryNote,
        snapPct,
        snapPctPrevAvg,
        targets,
        redzoneTouches,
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
      game_status: gameStatus,
      injury_note: injuryNote,
      snap_pct: snapPct,
      snap_pct_prev_avg: snapPctPrevAvg,
      targets,
      redzone_touches: redzoneTouches,
      source: "espn+nflverse+sportradar",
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
    candidatesFromEspn: injuries.length,
    usageLinesFromSportradar: usageLines.length,
    matched: matchedIds.size,
    unmatched: injuries.length - injuryMatches.size + (usageLines.length - usageMatches.size),
    written,
  };
}

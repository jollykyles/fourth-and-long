import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildNameTeamIndex, lookupByNameTeam, normalizeSportradarTeam } from "@/lib/players/nameMatch";
import { computePreseasonStatsHash } from "@/lib/signals/hash";

// Real box-score production for completed preseason games — confirmed live
// against the actual 2026 preseason (1 Hall of Fame game + 16 week-1 games,
// all real, all "closed"). Distinct from lib/signals/sportradar.ts's
// injury/practice-report endpoint, which is empty for preseason entirely
// (official practice-report filing is a regular-season-specific CBA
// requirement) — this is a different Sportradar endpoint family
// (games/*/schedule, games/*/statistics), same host and auth pattern.
const BASE_URL = "https://api.sportradar.com/nfl/official";

async function sportradarGet<T>(path: string, apiKey: string): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, { headers: { "x-api-key": apiKey } });
  if (!res.ok) throw new Error(`Sportradar ${path} failed: ${res.status} ${res.statusText}`);
  return res.json() as Promise<T>;
}

interface ScheduleGame {
  id: string;
  status: string;
}
interface ScheduleResponse {
  week: { games: ScheduleGame[] };
}

export interface CompletedGame {
  gameId: string;
  week: number;
}

/**
 * Walks preseason weeks 0..maxWeek and collects every game that's actually
 * finished ("closed"). Stops early (rather than erroring the whole call) if
 * a week's schedule fails to fetch — treated as "no more real weeks yet"
 * rather than a hard failure, since preseason only runs a few weeks.
 */
export async function fetchCompletedPreseasonGames(params: {
  apiKey: string;
  accessLevel: "trial" | "production";
  seasonYear: number;
  maxWeek?: number;
}): Promise<CompletedGame[]> {
  const games: CompletedGame[] = [];
  const maxWeek = params.maxWeek ?? 4;

  for (let week = 0; week <= maxWeek; week++) {
    let data: ScheduleResponse;
    try {
      data = await sportradarGet<ScheduleResponse>(
        `/${params.accessLevel}/v7/en/games/${params.seasonYear}/PRE/${week}/schedule.json`,
        params.apiKey
      );
    } catch {
      break;
    }
    for (const g of data.week.games) {
      if (g.status === "closed") games.push({ gameId: g.id, week });
    }
  }

  return games;
}

interface RawStatLine {
  name: string;
  position: string;
  targets?: number;
  receptions?: number;
  yards?: number;
  touchdowns?: number;
  attempts?: number;
  completions?: number;
  interceptions?: number;
  // Confirmed present on both the receiving and rushing blocks (real
  // capture, 2025 REG week 10) — lib/signals/usageStats.ts is the actual
  // consumer; preseasonStats.ts's own draft-board hash/ranking never reads
  // these, just carries them through the same already-working fetch.
  redzone_targets?: number;
  redzone_attempts?: number;
}
interface GameStatisticsResponse {
  summary: { home: { alias: string }; away: { alias: string } };
  statistics: {
    home: TeamStatBlock;
    away: TeamStatBlock;
  };
}
interface TeamStatBlock {
  receiving?: { players: RawStatLine[] };
  rushing?: { players: RawStatLine[] };
  passing?: { players: RawStatLine[] };
}

export interface PlayerGameStatLine {
  name: string;
  team: string;
  position: string;
  targets: number;
  receptions: number;
  receivingYards: number;
  receivingTds: number;
  redzoneTargets: number;
  rushAttempts: number;
  rushingYards: number;
  rushingTds: number;
  redzoneRushAttempts: number;
  passAttempts: number;
  passCompletions: number;
  passingYards: number;
  passingTds: number;
  interceptions: number;
}

function emptyLine(name: string, team: string, position: string): PlayerGameStatLine {
  return {
    name,
    team,
    position,
    targets: 0,
    receptions: 0,
    receivingYards: 0,
    receivingTds: 0,
    redzoneTargets: 0,
    rushAttempts: 0,
    rushingYards: 0,
    rushingTds: 0,
    redzoneRushAttempts: 0,
    passAttempts: 0,
    passCompletions: 0,
    passingYards: 0,
    passingTds: 0,
    interceptions: 0,
  };
}

/** One game's full receiving/rushing/passing box score, one line per player. */
export async function fetchGamePlayerStats(params: {
  apiKey: string;
  accessLevel: "trial" | "production";
  gameId: string;
}): Promise<PlayerGameStatLine[]> {
  const data = await sportradarGet<GameStatisticsResponse>(
    `/${params.accessLevel}/v7/en/games/${params.gameId}/statistics.json`,
    params.apiKey
  );

  const lines = new Map<string, PlayerGameStatLine>();
  const getLine = (name: string, team: string, position: string) => {
    const key = `${name}|${team}`;
    let line = lines.get(key);
    if (!line) {
      line = emptyLine(name, team, position);
      lines.set(key, line);
    }
    return line;
  };

  for (const side of ["home", "away"] as const) {
    const team = data.summary[side].alias;
    const stats = data.statistics[side];

    for (const p of stats.receiving?.players ?? []) {
      const line = getLine(p.name, team, p.position);
      line.targets += p.targets ?? 0;
      line.receptions += p.receptions ?? 0;
      line.receivingYards += p.yards ?? 0;
      line.receivingTds += p.touchdowns ?? 0;
      line.redzoneTargets += p.redzone_targets ?? 0;
    }
    for (const p of stats.rushing?.players ?? []) {
      const line = getLine(p.name, team, p.position);
      line.rushAttempts += p.attempts ?? 0;
      line.rushingYards += p.yards ?? 0;
      line.rushingTds += p.touchdowns ?? 0;
      line.redzoneRushAttempts += p.redzone_attempts ?? 0;
    }
    for (const p of stats.passing?.players ?? []) {
      const line = getLine(p.name, team, p.position);
      line.passAttempts += p.attempts ?? 0;
      line.passCompletions += p.completions ?? 0;
      line.passingYards += p.yards ?? 0;
      line.passingTds += p.touchdowns ?? 0;
      line.interceptions += p.interceptions ?? 0;
    }
  }

  return [...lines.values()];
}

/** Sums per-player stat lines across every completed game, plus a games-played count. */
export function aggregateStatLines(
  perGameLines: PlayerGameStatLine[][]
): Map<string, PlayerGameStatLine & { gamesPlayed: number }> {
  const totals = new Map<string, PlayerGameStatLine & { gamesPlayed: number }>();

  for (const gameLines of perGameLines) {
    for (const line of gameLines) {
      const key = `${line.name}|${line.team}`;
      const existing = totals.get(key);
      if (!existing) {
        totals.set(key, { ...line, gamesPlayed: 1 });
        continue;
      }
      existing.gamesPlayed += 1;
      existing.targets += line.targets;
      existing.receptions += line.receptions;
      existing.receivingYards += line.receivingYards;
      existing.receivingTds += line.receivingTds;
      existing.redzoneTargets += line.redzoneTargets;
      existing.rushAttempts += line.rushAttempts;
      existing.rushingYards += line.rushingYards;
      existing.rushingTds += line.rushingTds;
      existing.redzoneRushAttempts += line.redzoneRushAttempts;
      existing.passAttempts += line.passAttempts;
      existing.passCompletions += line.passCompletions;
      existing.passingYards += line.passingYards;
      existing.passingTds += line.passingTds;
      existing.interceptions += line.interceptions;
    }
  }

  return totals;
}

export interface RefreshPreseasonStatsResult {
  completedGames: number;
  aggregatedPlayers: number;
  matched: number;
  unmatched: number;
  written: number;
}

/**
 * Full pipeline: walk every completed preseason game, aggregate real
 * production per player, match to our sleeper_player_id space, and upsert
 * into player_preseason_stats. Idempotent — safe to re-run as more
 * preseason games complete; re-running with no new completed games just
 * re-derives the same totals (and the same stats_hash, so nothing
 * downstream regenerates unnecessarily).
 */
export async function refreshPreseasonStats(params: {
  apiKey: string;
  accessLevel: "trial" | "production";
  seasonYear: number;
}): Promise<RefreshPreseasonStatsResult> {
  const admin = createAdminClient();
  const season = String(params.seasonYear);

  const completedGames = await fetchCompletedPreseasonGames({
    apiKey: params.apiKey,
    accessLevel: params.accessLevel,
    seasonYear: params.seasonYear,
  });

  // Sequential, not Promise.all — confirmed live that firing all of a
  // week's game-stats requests in parallel trips the trial key's rate
  // limit (a real 429, not a fluke). One request at a time with a small
  // gap is slower but reliable; this route isn't latency-sensitive (cron,
  // not a user-facing request).
  const perGameLines: PlayerGameStatLine[][] = [];
  for (const g of completedGames) {
    perGameLines.push(
      await fetchGamePlayerStats({ apiKey: params.apiKey, accessLevel: params.accessLevel, gameId: g.gameId })
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  const aggregated = aggregateStatLines(perGameLines);

  // Same pagination discipline as lib/signals/refresh.ts — PostgREST caps a
  // single select at 1000 rows regardless of .range(), confirmed to break
  // matching almost entirely the first time this was missed.
  const cachedPlayers: { sleeper_player_id: string; full_name: string | null; nfl_team: string | null }[] = [];
  const PAGE_SIZE = 1000;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await admin
      .from("players")
      .select("sleeper_player_id, full_name, nfl_team")
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(`Couldn't load cached players: ${error.message}`);
    if (!data || data.length === 0) break;
    cachedPlayers.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  const nameTeamIndex = buildNameTeamIndex(
    Object.fromEntries(cachedPlayers.map((p) => [p.sleeper_player_id, { full_name: p.full_name, team: p.nfl_team }]))
  );

  let matched = 0;
  let unmatched = 0;
  const rows = [];
  for (const line of aggregated.values()) {
    const sleeperPlayerId = lookupByNameTeam(nameTeamIndex, line.name, normalizeSportradarTeam(line.team));
    if (!sleeperPlayerId) {
      unmatched += 1;
      continue;
    }
    matched += 1;

    const statsHash = computePreseasonStatsHash({
      gamesPlayed: line.gamesPlayed,
      targets: line.targets,
      receptions: line.receptions,
      receivingYards: line.receivingYards,
      receivingTds: line.receivingTds,
      rushAttempts: line.rushAttempts,
      rushingYards: line.rushingYards,
      rushingTds: line.rushingTds,
      passAttempts: line.passAttempts,
      passCompletions: line.passCompletions,
      passingYards: line.passingYards,
      passingTds: line.passingTds,
      interceptions: line.interceptions,
    });

    rows.push({
      sleeper_player_id: sleeperPlayerId,
      season,
      games_played: line.gamesPlayed,
      targets: line.targets,
      receptions: line.receptions,
      receiving_yards: line.receivingYards,
      receiving_tds: line.receivingTds,
      rush_attempts: line.rushAttempts,
      rushing_yards: line.rushingYards,
      rushing_tds: line.rushingTds,
      pass_attempts: line.passAttempts,
      pass_completions: line.passCompletions,
      passing_yards: line.passingYards,
      passing_tds: line.passingTds,
      interceptions: line.interceptions,
      stats_hash: statsHash,
      updated_at: new Date().toISOString(),
    });
  }

  let written = 0;
  if (rows.length > 0) {
    const { error: upsertErr, count } = await admin
      .from("player_preseason_stats")
      .upsert(rows, { onConflict: "sleeper_player_id,season", count: "exact" });
    if (upsertErr) throw new Error(`Couldn't write preseason stats: ${upsertErr.message}`);
    written = count ?? rows.length;
  }

  return {
    completedGames: completedGames.length,
    aggregatedPlayers: aggregated.size,
    matched,
    unmatched,
    written,
  };
}

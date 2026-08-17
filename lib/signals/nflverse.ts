import Papa from "papaparse";

// Confirmed real, working release asset (verified via HEAD request):
// https://github.com/nflverse/nflverse-data/releases/download/snap_counts/snap_counts_{year}.csv
// This is a *separate* pipeline from nflverse's injuries dataset (which is
// dead upstream, no 2025+ data) — snap counts are sourced from Pro Football
// Reference and, per nflverse's own docs, refresh 4x/day during the season.
const SNAP_COUNTS_URL = (year: number) =>
  `https://github.com/nflverse/nflverse-data/releases/download/snap_counts/snap_counts_${year}.csv`;

// Column names confirmed against nflreadr's own data dictionary.
interface SnapCountRow {
  season: string;
  game_type: string;
  week: string;
  player: string;
  position: string;
  team: string;
  offense_snaps: string;
  offense_pct: string;
}

export interface SnapCountSignal {
  playerName: string;
  team: string;
  position: string;
  week: number;
  offenseSnapPct: number | null;
}

/** Fetches and parses one season's full snap-count history from nflverse. */
export async function fetchSeasonSnapCounts(seasonYear: number): Promise<SnapCountSignal[]> {
  const res = await fetch(SNAP_COUNTS_URL(seasonYear));
  if (!res.ok) {
    throw new Error(`nflverse snap counts fetch failed: ${res.status} ${res.statusText}`);
  }
  const csvText = await res.text();

  const parsed = Papa.parse<SnapCountRow>(csvText, {
    header: true,
    skipEmptyLines: true,
  });

  return parsed.data
    .filter((row) => row.game_type === "REG") // start/sit calls are regular-season only
    .map((row) => ({
      playerName: row.player,
      team: row.team,
      position: row.position,
      week: Number(row.week),
      offenseSnapPct: row.offense_pct === "" ? null : Number(row.offense_pct),
    }));
}

/**
 * Trailing-average snap share per player, up to (not including) `throughWeek`.
 * This is the number the ambiguity heuristic compares a player's current
 * week against to catch a real usage trend, not just one noisy game.
 */
export function trailingSnapShareAverage(
  history: SnapCountSignal[],
  playerName: string,
  team: string,
  throughWeek: number,
  windowSize = 3
): number | null {
  const games = history
    .filter((s) => s.playerName === playerName && s.team === team && s.week < throughWeek)
    .sort((a, b) => b.week - a.week)
    .slice(0, windowSize)
    .map((s) => s.offenseSnapPct)
    .filter((pct): pct is number => pct !== null);

  if (games.length === 0) return null;
  return games.reduce((sum, pct) => sum + pct, 0) / games.length;
}

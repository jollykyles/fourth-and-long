import { createHash } from "node:crypto";
import type { GameStatus } from "@/lib/signals/ambiguity";

// Recomputed every time a player's signals are refreshed. Recommendations are
// only regenerated when this hash actually changes (see player_weekly_signals /
// recommendations schema) — this is what keeps LLM spend proportional to real
// changes in the world, not to how often the cron happens to run.
export interface CanonicalSignalInput {
  gameStatus: GameStatus;
  // ESPN's real injury-report commentary (lib/espn/injuries.ts) — included
  // so a genuinely new note re-triggers Claude even when gameStatus itself
  // didn't change (e.g. still "Questionable" but the prose now says
  // "trending toward playing" instead of "unclear").
  injuryNote: string | null;
  snapPct: number | null;
  snapPctPrevAvg: number | null;
  // Real target/red-zone-touch counts (lib/signals/usageStats.ts) —
  // included so a genuine week-over-week usage swing re-triggers Claude,
  // same reasoning as snapPct above.
  targets: number | null;
  redzoneTouches: number | null;
}

export function computeSignalHash(input: CanonicalSignalInput): string {
  // Fixed key order and null->"null" normalization so the same underlying
  // values always canonicalize to the same string, and therefore same hash,
  // regardless of object construction order.
  const canonical = [
    ["gameStatus", input.gameStatus],
    ["injuryNote", input.injuryNote],
    ["snapPct", roundOrNull(input.snapPct)],
    ["snapPctPrevAvg", roundOrNull(input.snapPctPrevAvg)],
    ["targets", input.targets],
    ["redzoneTouches", input.redzoneTouches],
  ]
    .map(([key, value]) => `${key}=${value ?? "null"}`)
    .join("|");

  return createHash("sha256").update(canonical).digest("hex");
}

// Snap % trends are noisy at high precision (e.g. 0.6667 vs 0.6668 shouldn't
// force a fresh $-spending regeneration) — round before hashing.
function roundOrNull(n: number | null): number | null {
  return n === null ? null : Math.round(n * 100) / 100;
}

export interface CanonicalPreseasonStatsInput {
  gamesPlayed: number;
  targets: number;
  receptions: number;
  receivingYards: number;
  receivingTds: number;
  rushAttempts: number;
  rushingYards: number;
  rushingTds: number;
  passAttempts: number;
  passCompletions: number;
  passingYards: number;
  passingTds: number;
  interceptions: number;
}

// Drives draft_board_entries regeneration the same way computeSignalHash
// drives recommendations regeneration — Claude only gets re-asked about a
// player once their real aggregated production actually changes.
export function computePreseasonStatsHash(input: CanonicalPreseasonStatsInput): string {
  const canonical = Object.entries(input)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("|");

  return createHash("sha256").update(canonical).digest("hex");
}

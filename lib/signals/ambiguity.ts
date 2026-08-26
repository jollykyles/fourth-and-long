import type { PracticeStatus, GameStatus } from "@/lib/signals/sportradar";

// Deterministic, zero-LLM-cost scoring — see the plan's cost-control section.
// A player only reaches Claude if one of these fires; everyone else gets no
// generated text at all. Tune the thresholds here from real beta feedback,
// not guesses — see build step 9.

const SNAP_SHARE_SWING_THRESHOLD = 0.15; // 15 percentage points
const TIMESHARE_BAND = 0.1; // two players within 10pts of each other
const TIMESHARE_CEILING = 0.65; // neither player has "clearly the starter" volume

export interface AmbiguityInput {
  playerId: string;
  position: string; // "RB" | "WR" | "TE" | ...
  practiceWed: PracticeStatus;
  practiceThu: PracticeStatus;
  practiceFri: PracticeStatus;
  gameStatus: GameStatus;
  snapPct: number | null;
  snapPctPrevAvg: number | null;
  // A real, recent ESPN news headline (lib/signals/newsFingerprint.ts) —
  // optional/undefined for a caller that doesn't have news data on hand at
  // all, null when there's genuinely none, or when this player isn't on an
  // Auto-Pilot-managed roster (news coverage is scoped there for now, see
  // that file's own comment). Any notable item is its own close-call
  // trigger, same standing as a game-status change — real news breaks
  // regardless of whether it also happens to move a practice report or
  // snap share.
  recentNewsHeadline?: string | null;
}

export interface AmbiguityResult {
  isCloseCall: boolean;
  reasons: string[]; // human-readable, also feeds the Claude prompt directly
}

const FLEX_ELIGIBLE_POSITIONS = new Set(["RB", "WR", "TE"]);

function practiceTrendChanged(input: AmbiguityInput): boolean {
  const days = [input.practiceWed, input.practiceThu, input.practiceFri].filter(
    (d): d is Exclude<PracticeStatus, null> => d !== null
  );
  return new Set(days).size > 1;
}

function snapShareSwung(input: AmbiguityInput): boolean {
  if (input.snapPct === null || input.snapPctPrevAvg === null) return false;
  return Math.abs(input.snapPct - input.snapPctPrevAvg) >= SNAP_SHARE_SWING_THRESHOLD;
}

/** Per-player checks only — game status, practice trend, snap-share swing. */
export function scorePlayerAmbiguity(input: AmbiguityInput): AmbiguityResult {
  const reasons: string[] = [];

  if (input.gameStatus === "questionable" || input.gameStatus === "doubtful") {
    reasons.push(`Game status: ${input.gameStatus}`);
  }
  if (practiceTrendChanged(input)) {
    reasons.push(
      `Practice trend: Wed ${input.practiceWed ?? "—"} → Thu ${input.practiceThu ?? "—"} → Fri ${input.practiceFri ?? "—"}`
    );
  }
  if (snapShareSwung(input)) {
    const from = Math.round((input.snapPctPrevAvg as number) * 100);
    const to = Math.round((input.snapPct as number) * 100);
    reasons.push(`Snap share moved ${from}% → ${to}%`);
  }
  if (input.recentNewsHeadline) {
    reasons.push(`Recent news: ${input.recentNewsHeadline}`);
  }

  return { isCloseCall: reasons.length > 0, reasons };
}

/**
 * Roster-level check: flags a real timeshare between two flex-eligible
 * players on the same roster (e.g. an RB committee) even when neither
 * player individually trips the per-player checks above.
 */
export function findRosterTimeshares(
  rosterPlayers: Array<{ playerId: string; position: string; snapPct: number | null }>
): Set<string> {
  const flagged = new Set<string>();
  const eligible = rosterPlayers.filter(
    (p) => FLEX_ELIGIBLE_POSITIONS.has(p.position) && p.snapPct !== null
  );

  for (let i = 0; i < eligible.length; i++) {
    for (let j = i + 1; j < eligible.length; j++) {
      const a = eligible[i];
      const b = eligible[j];
      const aPct = a.snapPct as number;
      const bPct = b.snapPct as number;
      const withinBand = Math.abs(aPct - bPct) <= TIMESHARE_BAND;
      const neitherIsClearStarter = aPct < TIMESHARE_CEILING && bPct < TIMESHARE_CEILING;
      if (withinBand && neitherIsClearStarter) {
        flagged.add(a.playerId);
        flagged.add(b.playerId);
      }
    }
  }

  return flagged;
}

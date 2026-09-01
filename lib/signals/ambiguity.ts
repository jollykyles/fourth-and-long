// Deterministic, zero-LLM-cost scoring — see the plan's cost-control section.
// A player only reaches Claude if one of these fires; everyone else gets no
// generated text at all. Tune the thresholds here from real beta feedback,
// not guesses — see build step 9.

export type GameStatus = "questionable" | "doubtful" | "out" | null;

const SNAP_SHARE_SWING_THRESHOLD = 0.15; // 15 percentage points
const TIMESHARE_BAND = 0.1; // two players within 10pts of each other
const TIMESHARE_CEILING = 0.65; // neither player has "clearly the starter" volume
// Raw counts, not percentages (lib/signals/usageStats.ts has no team pass-
// attempt total to compute a true target share against) — a 4-target
// week-over-week move is a real, meaningful role change at any volume
// level; smaller swings are noise. Red-zone touches are naturally
// low-count for almost every player (0-3 in a typical week), so a smaller
// absolute swing (2) already represents a real, proportionally large
// change in scoring opportunity.
const TARGETS_SWING_THRESHOLD = 4;
const REDZONE_TOUCHES_SWING_THRESHOLD = 2;

export interface AmbiguityInput {
  playerId: string;
  position: string; // "RB" | "WR" | "TE" | ...
  gameStatus: GameStatus;
  snapPct: number | null;
  snapPctPrevAvg: number | null;
  // A real, recent ESPN news headline (lib/signals/newsFingerprint.ts) —
  // optional/undefined for a caller that doesn't have news data on hand at
  // all, null when there's genuinely none, or when this player isn't on an
  // Auto-Pilot-managed roster (news coverage is scoped there for now, see
  // that file's own comment). Any notable item is its own close-call
  // trigger, same standing as a game-status change — real news breaks
  // regardless of whether it also happens to move a snap share.
  recentNewsHeadline?: string | null;
  // Real per-game usage counts (lib/signals/usageStats.ts). Unlike every
  // other field here (this week's own player_weekly_signals row), these
  // "PrevWeek" values come from a DIFFERENT week's row entirely — a
  // genuinely different comparison than snapPct/snapPctPrevAvg's intra-
  // week trailing average, fetched separately by the caller (see
  // lib/recommendations/generate.ts). Optional/undefined for a caller that
  // hasn't fetched the prior week's row at all.
  targets?: number | null;
  targetsPrevWeek?: number | null;
  redzoneTouches?: number | null;
  redzoneTouchesPrevWeek?: number | null;
}

export interface AmbiguityResult {
  isCloseCall: boolean;
  reasons: string[]; // human-readable, also feeds the Claude prompt directly
}

const FLEX_ELIGIBLE_POSITIONS = new Set(["RB", "WR", "TE"]);

function snapShareSwung(input: AmbiguityInput): boolean {
  if (input.snapPct === null || input.snapPctPrevAvg === null) return false;
  return Math.abs(input.snapPct - input.snapPctPrevAvg) >= SNAP_SHARE_SWING_THRESHOLD;
}

function targetsSwung(input: AmbiguityInput): boolean {
  if (input.targets == null || input.targetsPrevWeek == null) return false;
  return Math.abs(input.targets - input.targetsPrevWeek) >= TARGETS_SWING_THRESHOLD;
}

function redzoneTouchesSwung(input: AmbiguityInput): boolean {
  if (input.redzoneTouches == null || input.redzoneTouchesPrevWeek == null) return false;
  return Math.abs(input.redzoneTouches - input.redzoneTouchesPrevWeek) >= REDZONE_TOUCHES_SWING_THRESHOLD;
}

/**
 * Per-player checks only — game status (from lib/espn/injuries.ts, via
 * lib/signals/refresh.ts), snap-share swing, and real week-over-week
 * target/red-zone-usage swings (lib/signals/usageStats.ts). Deliberately
 * does NOT trigger on injuryNote presence alone: a real capture showed
 * over half of ESPN's whole-league injury report is status "Active"
 * (cleared, often stale backstory text) — the gameStatus check already
 * covers "this is a real current concern"; injuryNote is passed to Claude
 * as extra context once a player's already in front of it, not as its own
 * trigger.
 */
export function scorePlayerAmbiguity(input: AmbiguityInput): AmbiguityResult {
  const reasons: string[] = [];

  if (input.gameStatus === "questionable" || input.gameStatus === "doubtful" || input.gameStatus === "out") {
    reasons.push(`Game status: ${input.gameStatus}`);
  }
  if (snapShareSwung(input)) {
    const from = Math.round((input.snapPctPrevAvg as number) * 100);
    const to = Math.round((input.snapPct as number) * 100);
    reasons.push(`Snap share moved ${from}% → ${to}%`);
  }
  if (targetsSwung(input)) {
    reasons.push(`Targets moved ${input.targetsPrevWeek} → ${input.targets}`);
  }
  if (redzoneTouchesSwung(input)) {
    reasons.push(`Red-zone touches moved ${input.redzoneTouchesPrevWeek} → ${input.redzoneTouches}`);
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

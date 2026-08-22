// Pure, unit-tested bid-sizing policy for autonomous FAAB claims — kept
// separate from waiverDecisions.ts's claim/drop selection since this is a
// genuinely different concern (how much to risk of a real, finite budget)
// with its own user-facing setting (leagues.faab_bid_aggressiveness).
//
// No confirmed data exists anywhere on "the correct FAAB bid" — this is a
// deliberately simple, explainable heuristic, not a market model: bigger
// rank improvement over the drop candidate -> bigger bid, scaled within a
// range that never risks a large share of the remaining budget on a single
// claim, capped tighter for "conservative" than "aggressive".
export type FaabAggressiveness = "conservative" | "aggressive";

const AGGRESSIVENESS_RANGE: Record<FaabAggressiveness, { minPercent: number; maxPercent: number }> = {
  conservative: { minPercent: 5, maxPercent: 8 },
  aggressive: { minPercent: 10, maxPercent: 25 },
};

// A rank-gap at or above this is treated as "as good as it gets" for
// scaling purposes — an arbitrary but explainable ceiling (roughly "a
// bench-tier player being replaced by a clear starter"), not derived from
// any real data.
const RANK_GAP_SATURATION = 50;

export function computeFaabBid(
  rankGap: number,
  remainingBudget: number,
  aggressiveness: FaabAggressiveness
): number {
  if (remainingBudget <= 0) return 0;
  const { minPercent, maxPercent } = AGGRESSIVENESS_RANGE[aggressiveness];
  const gapFactor = Math.max(0, Math.min(1, rankGap / RANK_GAP_SATURATION));
  const percent = minPercent + gapFactor * (maxPercent - minPercent);
  const raw = Math.round((remainingBudget * percent) / 100);
  return Math.max(1, Math.min(raw, remainingBudget));
}

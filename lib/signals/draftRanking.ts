// Zero-cost ranking, same philosophy as lib/signals/ambiguity.ts — plain
// arithmetic decides who's worth a Claude call, not the other way around.
// Standard PPR-ish scoring weights (reception=1, yard=0.1, TD=6 for
// rushing/receiving; yard=0.04, TD=4, INT=-2 for passing) — industry-
// standard enough that any fantasy manager would recognize the numbers,
// used here only to rank *within* a position (comparing a QB's raw score
// to a WR's isn't meaningful, their scoring baselines differ).
export interface PreseasonStatLine {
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

export function fantasyPointsPerGame(stats: PreseasonStatLine): number {
  if (stats.gamesPlayed === 0) return 0;
  const total =
    stats.receptions * 1 +
    stats.receivingYards * 0.1 +
    stats.receivingTds * 6 +
    stats.rushingYards * 0.1 +
    stats.rushingTds * 6 +
    stats.passingYards * 0.04 +
    stats.passingTds * 4 -
    stats.interceptions * 2;
  return total / stats.gamesPlayed;
}

export interface DraftCandidate {
  sleeperPlayerId: string;
  position: string;
  stats: PreseasonStatLine;
}

export interface RankedCandidate extends DraftCandidate {
  rank: number;
  score: number;
}

const RANKED_POSITIONS = new Set(["QB", "RB", "WR", "TE"]);

/**
 * Ranks candidates within each position by points-per-game, requiring at
 * least one game played (a player with a real box score, not just someone
 * who happened to match a name). Returns only the top `perPosition` per
 * position — these are the only players worth a Claude call, everyone else
 * gets ranked but not reasoned about, same cost-control shape as the
 * ambiguity heuristic bounding the recommendations candidate list.
 */
export function rankDraftCandidates(
  candidates: DraftCandidate[],
  perPosition = 12
): RankedCandidate[] {
  const byPosition = new Map<string, DraftCandidate[]>();
  for (const c of candidates) {
    if (!RANKED_POSITIONS.has(c.position) || c.stats.gamesPlayed === 0) continue;
    const list = byPosition.get(c.position) ?? [];
    list.push(c);
    byPosition.set(c.position, list);
  }

  const ranked: RankedCandidate[] = [];
  for (const list of byPosition.values()) {
    const sorted = [...list].sort(
      (a, b) => fantasyPointsPerGame(b.stats) - fantasyPointsPerGame(a.stats)
    );
    sorted.slice(0, perPosition).forEach((c, i) => {
      ranked.push({ ...c, rank: i + 1, score: fantasyPointsPerGame(c.stats) });
    });
  }

  return ranked;
}

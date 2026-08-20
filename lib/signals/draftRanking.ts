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
  // Sleeper's own consensus fantasy-relevance signal (lower = more
  // relevant/higher real-world draft priority) — a real starter who played
  // conservative, brief preseason snaps still has to outrank a backup who
  // padded a stat line in extended garbage time.
  searchRank: number;
  stats: PreseasonStatLine;
}

export interface RankedCandidate extends DraftCandidate {
  rank: number;
  score: number;
}

const RANKED_POSITIONS = new Set(["QB", "RB", "WR", "TE"]);

/**
 * Ranks candidates within each position by real-world fantasy relevance
 * (searchRank), not raw preseason points-per-game — preseason production is
 * a small, noisy, single-digit-game sample dominated by backups seeing
 * extended mop-up reps against other teams' backups, so using it as the
 * *sort key* systematically buries real starters under camp/depth players.
 * Points-per-game is still computed and returned as `score` — useful
 * context for the reasoning step — but relevance decides rank.
 *
 * Deliberately does NOT require gamesPlayed > 0: teams routinely rest their
 * best, most established players for all of preseason, so requiring
 * preseason snaps to even be considered would systematically exclude the
 * actual best players in favor of whoever is fighting for a roster spot.
 * A candidate with zero preseason games just carries a zeroed stat line
 * through to the reasoning step, where "no preseason action" is itself a
 * meaningful signal for a proven starter, not a data gap.
 */
export function rankDraftCandidates(
  candidates: DraftCandidate[],
  perPosition = 12
): RankedCandidate[] {
  const byPosition = new Map<string, DraftCandidate[]>();
  for (const c of candidates) {
    if (!RANKED_POSITIONS.has(c.position)) continue;
    const list = byPosition.get(c.position) ?? [];
    list.push(c);
    byPosition.set(c.position, list);
  }

  const ranked: RankedCandidate[] = [];
  for (const list of byPosition.values()) {
    const sorted = [...list].sort((a, b) => a.searchRank - b.searchRank);
    sorted.slice(0, perPosition).forEach((c, i) => {
      ranked.push({ ...c, rank: i + 1, score: fantasyPointsPerGame(c.stats) });
    });
  }

  return ranked;
}

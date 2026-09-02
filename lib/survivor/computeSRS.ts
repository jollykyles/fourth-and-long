import type { TeamGameResult } from "@/lib/espn/teamGameResults";

// Simple Rating System — the standard, real method (same family Sagarin/
// ESPN's own SRS use) for adjusting a team's point differential by the
// strength of who they've actually played, rather than trusting raw
// differential on its own. Real gap this closes: a team +10/game against
// three bad teams isn't as strong as +10/game against three good ones,
// and the survivor advisor's original model conflated the two.
//
// Each team's rating = its own average scoring margin + the average
// rating of the opponents it has played, solved iteratively (ratings
// depend on other ratings, which depend on the first team's — this
// converges quickly, real SRS implementations typically use ~10-20
// iterations).
//
// A team with zero completed regular-season games (the honest reality for
// the whole league before Week 1 actually kicks off) gets a neutral 0
// rather than being estimated from preseason performance — preseason
// uses backups and isn't representative of real team strength, so a
// neutral prior (letting home-field alone decide) is more honest than a
// falsely-confident guess from noise.
export function computeSRS(gamesByTeam: Map<string, TeamGameResult[]>, iterations = 20): Map<string, number> {
  const teams = [...gamesByTeam.keys()];
  let ratings = new Map<string, number>(teams.map((t) => [t, 0]));

  for (let i = 0; i < iterations; i++) {
    const next = new Map<string, number>();
    for (const team of teams) {
      const games = gamesByTeam.get(team) ?? [];
      if (games.length === 0) {
        next.set(team, 0);
        continue;
      }
      const sum = games.reduce((acc, g) => acc + (g.ownScore - g.opponentScore) + (ratings.get(g.opponent) ?? 0), 0);
      next.set(team, sum / games.length);
    }
    ratings = next;
  }

  return ratings;
}

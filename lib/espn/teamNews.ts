import "server-only";
import { sleeperAbbrToEspnAbbr } from "@/lib/espn/proTeams";

// Same host/family as lib/espn/injuries.ts, but a genuinely different
// endpoint from the existing lib/espn/news.ts — that file hits ESPN's
// player-scoped fantasy news API (apis/fantasy/v2/games/ffl/news/players);
// this is ESPN's real, unauthenticated, team-scoped news feed. Confirmed
// live: ?team= wants ESPN's own abbreviation (e.g. "wsh"), not Sleeper's
// convention every other team-keyed table in this codebase uses — hence
// sleeperAbbrToEspnAbbr.
const TEAM_NEWS_URL = (espnAbbr: string, limit: number) =>
  `https://site.api.espn.com/apis/site/v2/sports/football/nfl/news?team=${espnAbbr.toLowerCase()}&limit=${limit}`;

interface EspnTeamNewsResponse {
  articles?: Array<{
    headline?: string;
    description?: string;
    published?: string;
  }>;
}

export interface TeamNewsItem {
  headline: string;
  description: string | null;
  published: string | null;
}

// Real, current team-level news for the Survivor Pool advisor's per-game
// analysis (lib/claude/survivorPrompts.ts) — narrative/"drama" context a
// pure stats/odds/injury view can't capture (a coaching change, a locker-
// room story, a suspension). Same "not a summary to take at face value"
// caveat as every other news source this codebase feeds to Claude — the
// prompt itself is what applies judgment, not this fetch.
export async function getTeamNews(sleeperAbbr: string, limit = 5): Promise<TeamNewsItem[]> {
  const espnAbbr = sleeperAbbrToEspnAbbr(sleeperAbbr);
  const res = await fetch(TEAM_NEWS_URL(espnAbbr, limit), { cache: "no-store" });
  if (!res.ok) throw new Error(`ESPN team news fetch failed for ${sleeperAbbr}: ${res.status}`);
  const data = (await res.json()) as EspnTeamNewsResponse;

  return (data.articles ?? [])
    .filter((a): a is { headline: string; description?: string; published?: string } => !!a.headline)
    .map((a) => ({
      headline: a.headline,
      description: a.description ?? null,
      published: a.published ?? null,
    }));
}

import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";
import { refreshOdds } from "@/lib/odds/refreshOdds";
import { getAllTeamRecordStats, type TeamRecordStats } from "@/lib/espn/teamStats";
import { getTeamNews, type TeamNewsItem } from "@/lib/espn/teamNews";
import { allEspnProTeamIds } from "@/lib/espn/proTeams";
import { generateSurvivorAnalysis } from "@/lib/claude/generateSurvivorAnalysis";
import type { SurvivorGameContext, TeamGameContext } from "@/lib/claude/survivorPrompts";

export interface SurvivorAnalysisSummary {
  season: string;
  week: number;
  gamesAnalyzed: number;
}

// Real per-team notable injuries for this week, reusing the fantasy
// pipeline's own already-fresh player_weekly_signals data (refreshed
// daily by app/api/cron/autopilot-decide) — zero new fetching needed.
// `players` is the global ~12k-player cache (supabase/migrations/
// 0001_init.sql), not roster-filtered, so this covers every real player
// on either team regardless of whether anyone has them on a fantasy
// roster at all.
async function getNotableInjuries(
  admin: ReturnType<typeof createAdminClient>,
  nflTeam: string,
  season: string,
  seasonType: string,
  week: number
): Promise<Array<{ name: string; position: string; status: string }>> {
  const { data: teamPlayers } = await admin.from("players").select("sleeper_player_id, full_name, position").eq("nfl_team", nflTeam);
  const ids = (teamPlayers ?? []).map((p) => p.sleeper_player_id);
  if (ids.length === 0) return [];

  const { data: signals } = await admin
    .from("player_weekly_signals")
    .select("sleeper_player_id, game_status")
    .eq("season", season)
    .eq("season_type", seasonType)
    .eq("week", week)
    .in("sleeper_player_id", ids)
    .not("game_status", "is", null);

  const playerById = new Map((teamPlayers ?? []).map((p) => [p.sleeper_player_id, p]));
  return (signals ?? [])
    .map((s) => {
      const p = playerById.get(s.sleeper_player_id);
      return { name: p?.full_name ?? s.sleeper_player_id, position: p?.position ?? "?", status: s.game_status as string };
    })
    .filter((i) => i.name && i.position);
}

// Raw decimal moneyline -> implied win probability, normalized (vig
// removed) — see lib/claude/survivorPrompts.ts's own comment on why. Null
// through if either side's moneyline is missing (no fair comparison
// possible without both).
function normalizedWinProbabilities(homeDecimal: number | null, awayDecimal: number | null): [number | null, number | null] {
  if (homeDecimal === null || awayDecimal === null || homeDecimal <= 0 || awayDecimal <= 0) return [null, null];
  const homeRaw = 1 / homeDecimal;
  const awayRaw = 1 / awayDecimal;
  const sum = homeRaw + awayRaw;
  return [homeRaw / sum, awayRaw / sum];
}

function buildTeamContext(
  team: string,
  isHome: boolean,
  stats: TeamRecordStats | undefined,
  impliedWinProbability: number | null,
  injuries: Array<{ name: string; position: string; status: string }>,
  news: TeamNewsItem[]
): TeamGameContext {
  return {
    team,
    isHome,
    recordSummary: stats?.summary ?? null,
    avgPointsFor: stats?.avgPointsFor ?? null,
    avgPointsAgainst: stats?.avgPointsAgainst ?? null,
    differential: stats?.differential ?? null,
    impliedWinProbability,
    notableInjuries: injuries,
    news: news.slice(0, 4).map((n) => ({ headline: n.headline, description: n.description })),
  };
}

// The Survivor Pool advisor's real end-to-end pipeline — real, current
// moneyline/spread/total (on-demand refresh, not the existing hourly
// fantasy cron — see lib/odds/theOddsApi.ts's own comment on why), real
// team records/scoring (lib/espn/teamStats.ts), real team news
// (lib/espn/teamNews.ts), real current injuries (reused from the fantasy
// pipeline's own data), and real weather (reused from game_weather as-is
// — confirmed to already cover every game, not just fantasy-relevant
// ones). One Claude call per game (both teams at once), cached into
// survivor_game_analysis so repeat page visits are instant until the next
// manual refresh.
export async function computeWeeklySurvivorAnalysis(): Promise<SurvivorAnalysisSummary> {
  const admin = createAdminClient();
  const nflState = await getNflState();
  const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];
  const season = nflState.season;
  const week = nflState.week;

  const oddsApiKey = process.env.ODDS_API_KEY;
  if (!oddsApiKey) throw new Error("ODDS_API_KEY is not configured.");
  await refreshOdds(oddsApiKey, true);

  const [{ data: oddsRows }, teamStats, { data: weatherRows }] = await Promise.all([
    admin.from("team_week_odds").select("*").eq("season", season).eq("season_type", seasonType).eq("week", week),
    getAllTeamRecordStats(allEspnProTeamIds()),
    admin.from("game_weather").select("*").eq("season", season).eq("season_type", seasonType).eq("week", week),
  ]);

  const weatherByTeam = new Map((weatherRows ?? []).map((w) => [w.nfl_team, w]));
  const homeRows = (oddsRows ?? []).filter((r) => r.is_home);

  // A full week is ~16 games — run one at a time (news fetches + a real
  // Claude call each) and this comfortably exceeds Vercel's 60s Hobby
  // ceiling. Analyzed in parallel instead: nothing about one game's
  // analysis depends on another's, and this is a low-frequency, small-
  // scale internal tool, not something that needs a bounded-concurrency
  // queue to be polite to any of these APIs.
  const results = await Promise.all(
    homeRows.map(async (homeRow) => {
      const awayRow = (oddsRows ?? []).find((r) => r.nfl_team === homeRow.opponent && !r.is_home);
      if (!awayRow) return false;

      const [homeNews, awayNews, homeInjuries, awayInjuries] = await Promise.all([
        getTeamNews(homeRow.nfl_team).catch(() => []),
        getTeamNews(awayRow.nfl_team).catch(() => []),
        getNotableInjuries(admin, homeRow.nfl_team, season, seasonType, week),
        getNotableInjuries(admin, awayRow.nfl_team, season, seasonType, week),
      ]);

      const [homeWinProb, awayWinProb] = normalizedWinProbabilities(homeRow.moneyline, awayRow.moneyline);
      const weather = weatherByTeam.get(homeRow.nfl_team);

      const ctx: SurvivorGameContext = {
        homeTeam: buildTeamContext(homeRow.nfl_team, true, teamStats.get(homeRow.nfl_team), homeWinProb, homeInjuries, homeNews),
        awayTeam: buildTeamContext(awayRow.nfl_team, false, teamStats.get(awayRow.nfl_team), awayWinProb, awayInjuries, awayNews),
        spread: homeRow.spread,
        gameTotal: homeRow.total,
        isDome: weather?.is_dome ?? false,
        temperatureF: weather?.temperature_f ?? null,
        windMph: weather?.wind_mph ?? null,
        precipitationChance: weather?.precipitation_chance ?? null,
        season,
        week,
      };

      const verdict = await generateSurvivorAnalysis(ctx);

      const { error } = await admin.from("survivor_game_analysis").upsert(
        {
          season,
          season_type: seasonType,
          week,
          home_team: homeRow.nfl_team,
          away_team: awayRow.nfl_team,
          verdict: {
            pickedTeam: verdict.pickedTeam,
            confidence: verdict.confidence,
            reasoning: verdict.reasoning,
            citedSignals: verdict.citedSignals,
          },
          model: verdict.model,
          generated_at: new Date().toISOString(),
        },
        { onConflict: "season,season_type,week,home_team" }
      );
      if (error) throw new Error(`Couldn't save survivor analysis for ${homeRow.nfl_team}: ${error.message}`);
      return true;
    })
  );

  return { season, week, gamesAnalyzed: results.filter(Boolean).length };
}

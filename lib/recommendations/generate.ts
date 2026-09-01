import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { scorePlayerAmbiguity, type AmbiguityInput } from "@/lib/signals/ambiguity";
import { refreshPlayerNews, getNewsFingerprints } from "@/lib/signals/newsFingerprint";
import { computeSignalHash } from "@/lib/signals/hash";
import { generateRecommendation } from "@/lib/claude/generate";
import { CLAUDE_MODEL } from "@/lib/claude/client";
import { withRetry } from "@/lib/supabase/withRetry";
import { mapWithConcurrency } from "@/lib/concurrency";

interface PlayerRow {
  sleeper_player_id: string;
  full_name: string | null;
  position: string | null;
  nfl_team: string | null;
  espn_player_id: number | null;
}

interface OddsRow {
  nfl_team: string;
  spread: number | null;
  total: number | null;
}

interface WeatherRow {
  nfl_team: string;
  is_dome: boolean;
  temperature_f: number | null;
  wind_mph: number | null;
  precipitation_chance: number | null;
}

interface SignalRow {
  sleeper_player_id: string;
  game_status: AmbiguityInput["gameStatus"];
  injury_note: string | null;
  snap_pct: number | null;
  snap_pct_prev_avg: number | null;
  targets: number | null;
  redzone_touches: number | null;
  signal_hash: string;
}

interface PrevWeekUsageRow {
  sleeper_player_id: string;
  targets: number | null;
  redzone_touches: number | null;
}

const PAGE_SIZE = 1000;

// ESPN's injury report (lib/espn/injuries.ts) covers every position, but
// only these ever show up on a standard fantasy roster — no point
// spending a Claude call on an offensive lineman or IDP-only player
// nobody can start or sit.
const FANTASY_RELEVANT_POSITIONS = new Set(["QB", "RB", "WR", "TE", "K", "DEF"]);

async function fetchAllPages<T>(
  query: (offset: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    // See lib/supabase/withRetry.ts — the same reproduced transient
    // connection-pool failure applies to any tight sequential-request loop
    // like this one, not just the players sync.
    const { data, error } = await withRetry(() => query(offset));
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return all;
}

export interface GenerateRecommendationsResult {
  signalRows: number;
  candidatesConsidered: number;
  cacheHits: number;
  generated: number;
  errors: number;
  model: string;
}

// Batch pass over EVERY fantasy-relevant player with a resolved ESPN id
// (lib/players/syncEspnIdentity.ts) — not just whoever's on a paid
// Auto-Pilot roster, and not gated on the isCloseCall ambiguity heuristic
// the way this used to be. That combination is exactly what missed a real
// situation once: a player placed on the commissioner's exempt list
// (cannot play at all) had a news story about it, but nothing here ever
// saw it — the player wasn't on any Auto-Pilot roster this ran for, so
// news was never fetched for him, and the ambiguity heuristic never got
// the chance to fire on a headline it never received. Extracted out of
// app/api/recommendations/generate/route.ts so app/api/cron/
// autopilot-run/route.ts (and now app/api/cron/refresh-player-
// intelligence/route.ts) can call it directly rather than self-fetching
// its own route over HTTP — this project has already been burned once by
// a domain-redirect misconfiguration (see next.config.ts's redirect
// history), and a cron calling itself through the public domain would be
// newly exposed to that exact failure mode for no benefit over a plain
// function call.
//
// Deliberately doesn't run findRosterTimeshares here — that check needs a
// specific roster's players (which flex-eligible players are together on
// one team), which doesn't exist at this global, roster-agnostic pass. It
// belongs at dashboard render time instead, applied to one user's roster.
//
// Cost control is the SAME mechanism it always was — the (sleeper_player_id,
// season, week, signal_hash, news_fingerprint) cache on the recommendations
// table means Claude only gets called for a player whose signals or news
// actually changed since the last time this ran, regardless of how many
// players are in the candidate pool. NEW_CALL_CAP is a safety ceiling
// against a genuine worst-case spike (Week 1, a mass-injury Sunday), not
// the everyday throttle the old, much smaller close-call-only pool relied
// on — a player who misses the cap this run just waits for the next one;
// verdictFor (lineupDecisions.ts) returns null for it and the decision
// engine falls through to injury/bye/projection triggers instead, the same
// soft degradation as before.
//
// 200 was tried first and confirmed too high: a real cold-start run (every
// candidate needing generation — the actual worst case this cap exists
// for) took ~57s at CLAUDE_CONCURRENCY 10, which combined with anything
// else in the same request nearly hit Vercel's 60s Hobby ceiling outright
// (see app/api/cron/refresh-player-intelligence/route.ts's own history —
// a real run at this cap plus a separate identity sync in the same
// request produced an actual 504). 120 leaves real margin on its own,
// running as its own route with nothing else sharing the budget.
const NEW_CALL_CAP = 120;
const CLAUDE_CONCURRENCY = 10;

export async function generateWeeklyRecommendations(params: {
  season: string;
  week: number;
  seasonType?: string;
}): Promise<GenerateRecommendationsResult> {
  const seasonType = params.seasonType ?? "REG";
  const admin = createAdminClient();

  const players = await fetchAllPages<PlayerRow>((offset) =>
    admin
      .from("players")
      .select("sleeper_player_id, full_name, position, nfl_team, espn_player_id")
      .not("espn_player_id", "is", null)
      .in("position", [...FANTASY_RELEVANT_POSITIONS])
      .range(offset, offset + PAGE_SIZE - 1)
  );

  // Refresh news for the WHOLE candidate pool, not a caller-supplied
  // roster-scoped subset — this is the actual fix for the gap above.
  const espnPlayerIds = players.map((p) => p.espn_player_id).filter((id): id is number => id !== null);
  await refreshPlayerNews(espnPlayerIds);
  const newsFingerprints = await getNewsFingerprints(espnPlayerIds);

  const signalRows = await fetchAllPages<SignalRow>((offset) =>
    admin
      .from("player_weekly_signals")
      .select("sleeper_player_id, game_status, injury_note, snap_pct, snap_pct_prev_avg, targets, redzone_touches, signal_hash")
      .eq("season", params.season)
      .eq("season_type", seasonType)
      .eq("week", params.week)
      .range(offset, offset + PAGE_SIZE - 1)
  );
  const signalsByPlayer = new Map(signalRows.map((r) => [r.sleeper_player_id, r]));

  // Prior week's usage — a fundamentally different comparison from
  // snap_pct's own intra-week trailing average, see ambiguity.ts's own
  // comment on targetsPrevWeek/redzoneTouchesPrevWeek. Week 1 (or the
  // first tracked week after a bye) simply has no prior row — every field
  // stays null, same as "no signal yet" everywhere else in this file.
  const prevWeekUsageRows =
    params.week > 1
      ? await fetchAllPages<PrevWeekUsageRow>((offset) =>
          admin
            .from("player_weekly_signals")
            .select("sleeper_player_id, targets, redzone_touches")
            .eq("season", params.season)
            .eq("season_type", seasonType)
            .eq("week", params.week - 1)
            .range(offset, offset + PAGE_SIZE - 1)
        )
      : [];
  const prevWeekUsageByPlayer = new Map(prevWeekUsageRows.map((r) => [r.sleeper_player_id, r]));

  // DraftKings spreads/totals (lib/odds/refreshOdds.ts) — game-script
  // context, not part of the signal_hash cache key. A line moving mid-week
  // won't by itself trigger a fresh Claude look; in practice a real line
  // move (injury news, a starter ruled out) usually comes with a
  // corresponding signal/news change that already would. Accepted as a
  // known rough edge rather than complicating the cache key for it.
  const oddsRows = await fetchAllPages<OddsRow>((offset) =>
    admin
      .from("team_week_odds")
      .select("nfl_team, spread, total")
      .eq("season", params.season)
      .eq("season_type", seasonType)
      .eq("week", params.week)
      .range(offset, offset + PAGE_SIZE - 1)
  );
  const oddsByTeam = new Map(oddsRows.map((r) => [r.nfl_team, r]));

  // Real per-game forecast (lib/signals/refreshGameWeather.ts) — same
  // "not part of the signal_hash cache key" reasoning as odds above.
  const weatherRows = await fetchAllPages<WeatherRow>((offset) =>
    admin
      .from("game_weather")
      .select("nfl_team, is_dome, temperature_f, wind_mph, precipitation_chance")
      .eq("season", params.season)
      .eq("season_type", seasonType)
      .eq("week", params.week)
      .range(offset, offset + PAGE_SIZE - 1)
  );
  const weatherByTeam = new Map(weatherRows.map((r) => [r.nfl_team, r]));

  // A player with no ESPN injury-report presence at all (the common case
  // — most players are never on it) gets no player_weekly_signals row, not
  // a blocker to grading them: falls back to an all-null signal snapshot,
  // which still hashes to a stable, cacheable value (see
  // computeSignalHash) — news alone can still change their fingerprint and
  // trigger a fresh look even with zero injury-report signal.
  const candidates = players.map((p) => {
    const signal = signalsByPlayer.get(p.sleeper_player_id) ?? null;
    const news = p.espn_player_id !== null ? newsFingerprints.get(p.espn_player_id) : undefined;
    const odds = p.nfl_team !== null ? oddsByTeam.get(p.nfl_team) : undefined;
    const weather = p.nfl_team !== null ? weatherByTeam.get(p.nfl_team) : undefined;
    const prevWeekUsage = prevWeekUsageByPlayer.get(p.sleeper_player_id);
    const signalHash =
      signal?.signal_hash ??
      computeSignalHash({ gameStatus: null, injuryNote: null, snapPct: null, snapPctPrevAvg: null, targets: null, redzoneTouches: null });
    return {
      player: p,
      signal,
      signalHash,
      newsFingerprint: news?.fingerprint ?? null,
      recentNews: news ? `${news.headline}${news.story ? ` ${news.story}` : ""}` : null,
      spread: odds?.spread ?? null,
      gameTotal: odds?.total ?? null,
      isDome: weather?.is_dome ?? false,
      temperatureF: weather?.temperature_f ?? null,
      windMph: weather?.wind_mph ?? null,
      precipitationChance: weather?.precipitation_chance ?? null,
      targetsPrevWeek: prevWeekUsage?.targets ?? null,
      redzoneTouchesPrevWeek: prevWeekUsage?.redzone_touches ?? null,
      ambiguity: scorePlayerAmbiguity({
        playerId: p.sleeper_player_id,
        position: p.position ?? "",
        gameStatus: signal?.game_status ?? null,
        snapPct: signal?.snap_pct ?? null,
        snapPctPrevAvg: signal?.snap_pct_prev_avg ?? null,
        recentNewsHeadline: news?.headline ?? null,
        targets: signal?.targets ?? null,
        targetsPrevWeek: prevWeekUsage?.targets ?? null,
        redzoneTouches: signal?.redzone_touches ?? null,
        redzoneTouchesPrevWeek: prevWeekUsage?.redzone_touches ?? null,
      }),
    };
  });

  const existingRecs = await fetchAllPages<{ sleeper_player_id: string; signal_hash: string; news_fingerprint: string | null }>(
    (offset) =>
      admin
        .from("recommendations")
        .select("sleeper_player_id, signal_hash, news_fingerprint")
        .eq("season", params.season)
        .eq("season_type", seasonType)
        .eq("week", params.week)
        .range(offset, offset + PAGE_SIZE - 1)
  );
  // news_fingerprint participates in the cache key alongside signal_hash —
  // a player with an unchanged signal_hash but a genuinely new news item
  // still needs a fresh Claude look. Empty string stands in for null so two
  // different "no fingerprint" rows still match each other in the Set.
  const alreadyGenerated = new Set(
    existingRecs.map((r) => `${r.sleeper_player_id}|${r.signal_hash}|${r.news_fingerprint ?? ""}`)
  );

  const toGenerate = candidates.filter(
    (c) => !alreadyGenerated.has(`${c.player.sleeper_player_id}|${c.signalHash}|${c.newsFingerprint ?? ""}`)
  );
  const bounded = toGenerate.slice(0, NEW_CALL_CAP);

  let generated = 0;
  let errors = 0;
  await mapWithConcurrency(
    bounded,
    CLAUDE_CONCURRENCY,
    async ({
      player,
      signal,
      signalHash,
      ambiguity,
      newsFingerprint,
      recentNews,
      spread,
      gameTotal,
      isDome,
      temperatureF,
      windMph,
      precipitationChance,
      targetsPrevWeek,
      redzoneTouchesPrevWeek,
    }) => {
      try {
        const result = await generateRecommendation({
          playerName: player.full_name ?? player.sleeper_player_id,
          position: player.position ?? "",
          team: player.nfl_team ?? null,
          season: params.season,
          week: params.week,
          gameStatus: signal?.game_status ?? null,
          injuryNote: signal?.injury_note ?? null,
          snapPct: signal?.snap_pct ?? null,
          snapPctPrevAvg: signal?.snap_pct_prev_avg ?? null,
          targets: signal?.targets ?? null,
          targetsPrevWeek,
          redzoneTouches: signal?.redzone_touches ?? null,
          redzoneTouchesPrevWeek,
          ambiguityReasons: ambiguity.reasons,
          recentNews,
          spread,
          gameTotal,
          isDome,
          temperatureF,
          windMph,
          precipitationChance,
        });

        const { error: insertErr } = await admin.from("recommendations").insert({
          sleeper_player_id: player.sleeper_player_id,
          season: params.season,
          season_type: seasonType,
          week: params.week,
          signal_hash: signalHash,
          news_fingerprint: newsFingerprint,
          is_close_call: ambiguity.isCloseCall,
          verdict: result.verdict,
          reasoning_markdown: result.reasoningMarkdown,
          model: result.model,
          prompt_tokens: result.promptTokens,
          completion_tokens: result.completionTokens,
        });
        if (insertErr) throw new Error(insertErr.message);
        generated += 1;
      } catch (err) {
        console.error("recommendation generation failed for", player.sleeper_player_id, err);
        errors += 1;
      }
    }
  );

  // Only real signal on how close to the cap actual runs get — no
  // production timing data existed before this feature, so this is what
  // "tune from real data, not guesses" (ambiguity.ts's own stated
  // discipline) actually looks like going forward.
  console.log(
    `generateWeeklyRecommendations: ${candidates.length} candidates, ${toGenerate.length} needing generation, ${bounded.length} processed (cap ${NEW_CALL_CAP})`
  );

  return {
    signalRows: signalRows.length,
    candidatesConsidered: candidates.length,
    cacheHits: candidates.length - toGenerate.length,
    generated,
    errors,
    model: CLAUDE_MODEL,
  };
}

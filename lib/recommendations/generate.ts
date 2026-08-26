import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { scorePlayerAmbiguity, type AmbiguityInput } from "@/lib/signals/ambiguity";
import { getNewsFingerprints } from "@/lib/signals/newsFingerprint";
import { generateRecommendation } from "@/lib/claude/generate";
import { CLAUDE_MODEL } from "@/lib/claude/client";
import { withRetry } from "@/lib/supabase/withRetry";
import { mapWithConcurrency } from "@/lib/concurrency";

interface SignalRow {
  sleeper_player_id: string;
  season: string;
  week: number;
  practice_wed: AmbiguityInput["practiceWed"];
  practice_thu: AmbiguityInput["practiceThu"];
  practice_fri: AmbiguityInput["practiceFri"];
  game_status: AmbiguityInput["gameStatus"];
  snap_pct: number | null;
  snap_pct_prev_avg: number | null;
  signal_hash: string;
  players: { full_name: string | null; position: string | null; nfl_team: string | null } | null;
}

const PAGE_SIZE = 1000;

// Sportradar's injury report covers every position, but only these ever
// show up on a standard fantasy roster — no point spending a Claude call on
// an offensive lineman or IDP-only player nobody can start or sit.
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
  closeCalls: number;
  cacheHits: number;
  generated: number;
  errors: number;
  model: string;
}

// Batch pass: scores every signal row for this week with the zero-cost
// ambiguity heuristic, then calls Claude only for players that are both a
// genuine close call AND missing a recommendation for their current
// signal_hash (global cache — see the plan's cost-control notes). Extracted
// out of app/api/recommendations/generate/route.ts so
// app/api/cron/autopilot-run/route.ts can call it directly rather than
// self-fetching its own route over HTTP — this project has already been
// burned once by a domain-redirect misconfiguration (see next.config.ts's
// redirect history), and a cron calling itself through the public domain
// would be newly exposed to that exact failure mode for no benefit over a
// plain function call.
//
// Deliberately doesn't run findRosterTimeshares here — that check needs a
// specific roster's players (which flex-eligible players are together on
// one team), which doesn't exist at this global, roster-agnostic pass. It
// belongs at dashboard render time instead, applied to one user's roster.
// No cap existed anywhere in this codebase before news became a trigger
// here — confirmed by grep, not assumed. Real news breaks far more often
// per player per week than a snap-share swing does, so this loop needed
// both parallelization and a hard ceiling once it started firing more
// often. A close call that misses the cap this run just waits one more day
// — verdictFor (lineupDecisions.ts) returns null for it and the decision
// engine falls through to injury/bye/projection triggers instead, a soft
// degradation, not a broken invariant, which is what makes a tight cap
// safe to ship without real production timing data yet.
const NEW_CALL_CAP = 25;
const CLAUDE_CONCURRENCY = 6;

export async function generateWeeklyRecommendations(params: {
  season: string;
  week: number;
  seasonType?: string;
  // sleeper_player_id -> espn_player_id, for whichever players this run's
  // caller already resolved (Auto-Pilot-managed rosters — see
  // app/api/cron/autopilot-run/route.ts's refreshNewsForManagedRosters).
  // Missing/empty for any other caller (e.g. a manual/test invocation) —
  // those candidates just get no news signal this run, not an error. This
  // is the transitional bridge lib/signals/newsFingerprint.ts's own
  // comment describes — news itself stays ESPN-id-native throughout.
  newsPlayerMap?: Map<string, number>;
}): Promise<GenerateRecommendationsResult> {
  const seasonType = params.seasonType ?? "REG";
  const newsPlayerMap = params.newsPlayerMap ?? new Map<string, number>();
  const admin = createAdminClient();

  const signalRows = await fetchAllPages<SignalRow>((offset) =>
    admin
      .from("player_weekly_signals")
      .select("*, players(full_name, position, nfl_team)")
      .eq("season", params.season)
      .eq("season_type", seasonType)
      .eq("week", params.week)
      .range(offset, offset + PAGE_SIZE - 1)
  );

  const newsFingerprints = await getNewsFingerprints([...newsPlayerMap.values()]);

  const candidates = signalRows
    .filter((row) => FANTASY_RELEVANT_POSITIONS.has(row.players?.position ?? ""))
    .map((row) => {
      const espnPlayerId = newsPlayerMap.get(row.sleeper_player_id);
      const news = espnPlayerId !== undefined ? newsFingerprints.get(espnPlayerId) : undefined;
      return {
        row,
        newsFingerprint: news?.fingerprint ?? null,
        recentNews: news ? `${news.headline}${news.story ? ` ${news.story}` : ""}` : null,
        ambiguity: scorePlayerAmbiguity({
          playerId: row.sleeper_player_id,
          position: row.players?.position ?? "",
          practiceWed: row.practice_wed,
          practiceThu: row.practice_thu,
          practiceFri: row.practice_fri,
          gameStatus: row.game_status,
          snapPct: row.snap_pct,
          snapPctPrevAvg: row.snap_pct_prev_avg,
          recentNewsHeadline: news?.headline ?? null,
        }),
      };
    })
    .filter((c) => c.ambiguity.isCloseCall);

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
    (c) => !alreadyGenerated.has(`${c.row.sleeper_player_id}|${c.row.signal_hash}|${c.newsFingerprint ?? ""}`)
  );
  const bounded = toGenerate.slice(0, NEW_CALL_CAP);

  let generated = 0;
  let errors = 0;
  await mapWithConcurrency(bounded, CLAUDE_CONCURRENCY, async ({ row, ambiguity, newsFingerprint, recentNews }) => {
    try {
      const result = await generateRecommendation({
        playerName: row.players?.full_name ?? row.sleeper_player_id,
        position: row.players?.position ?? "",
        team: row.players?.nfl_team ?? null,
        season: params.season,
        week: params.week,
        practiceWed: row.practice_wed,
        practiceThu: row.practice_thu,
        practiceFri: row.practice_fri,
        gameStatus: row.game_status,
        snapPct: row.snap_pct,
        snapPctPrevAvg: row.snap_pct_prev_avg,
        ambiguityReasons: ambiguity.reasons,
        recentNews,
      });

      const { error: insertErr } = await admin.from("recommendations").insert({
        sleeper_player_id: row.sleeper_player_id,
        season: params.season,
        season_type: seasonType,
        week: params.week,
        signal_hash: row.signal_hash,
        news_fingerprint: newsFingerprint,
        is_close_call: true,
        verdict: result.verdict,
        reasoning_markdown: result.reasoningMarkdown,
        model: result.model,
        prompt_tokens: result.promptTokens,
        completion_tokens: result.completionTokens,
      });
      if (insertErr) throw new Error(insertErr.message);
      generated += 1;
    } catch (err) {
      console.error("recommendation generation failed for", row.sleeper_player_id, err);
      errors += 1;
    }
  });

  // Only real signal on how close to the cap actual runs get — no
  // production timing data existed before this feature, so this is what
  // "tune from real data, not guesses" (ambiguity.ts's own stated
  // discipline) actually looks like going forward.
  console.log(
    `generateWeeklyRecommendations: ${candidates.length} close calls, ${toGenerate.length} needing generation, ${bounded.length} processed (cap ${NEW_CALL_CAP})`
  );

  return {
    signalRows: signalRows.length,
    closeCalls: candidates.length,
    cacheHits: candidates.length - toGenerate.length,
    generated,
    errors,
    model: CLAUDE_MODEL,
  };
}

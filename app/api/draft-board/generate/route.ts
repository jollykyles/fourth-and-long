import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { rankDraftCandidates, type DraftCandidate, type PreseasonStatLine } from "@/lib/signals/draftRanking";
import { computePreseasonStatsHash } from "@/lib/signals/hash";
import { generateDraftBlurb } from "@/lib/claude/generateDraftBlurb";
import { CLAUDE_MODEL } from "@/lib/claude/client";

const PAGE_SIZE = 1000;

async function fetchAllPages<T>(
  query: (offset: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await query(offset);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return all;
}

interface PlayerRow {
  sleeper_player_id: string;
  full_name: string;
  position: string;
  nfl_team: string | null;
  search_rank: number;
}

interface StatsRow {
  sleeper_player_id: string;
  games_played: number;
  targets: number;
  receptions: number;
  receiving_yards: number;
  receiving_tds: number;
  rush_attempts: number;
  rushing_yards: number;
  rushing_tds: number;
  pass_attempts: number;
  pass_completions: number;
  passing_yards: number;
  passing_tds: number;
  interceptions: number;
  stats_hash: string;
}

const ZERO_STATS: PreseasonStatLine = {
  gamesPlayed: 0,
  targets: 0,
  receptions: 0,
  receivingYards: 0,
  receivingTds: 0,
  rushAttempts: 0,
  rushingYards: 0,
  rushingTds: 0,
  passAttempts: 0,
  passCompletions: 0,
  passingYards: 0,
  passingTds: 0,
  interceptions: 0,
};
const ZERO_STATS_HASH = computePreseasonStatsHash({
  gamesPlayed: 0,
  targets: 0,
  receptions: 0,
  receivingYards: 0,
  receivingTds: 0,
  rushAttempts: 0,
  rushingYards: 0,
  rushingTds: 0,
  passAttempts: 0,
  passCompletions: 0,
  passingYards: 0,
  passingTds: 0,
  interceptions: 0,
});

// Sleeper's own consensus fantasy-relevance ranking (lower = more relevant;
// obscure/camp players carry a huge number or null). This bounds the
// candidate pool to a realistic fantasy-relevant universe — the pool itself
// comes from the players table, NOT player_preseason_stats, because teams
// routinely rest their best, most established players all preseason (e.g.
// Jahmyr Gibbs: search_rank 1, zero preseason games) — building the pool
// from preseason stats would exclude exactly the players a draft board most
// needs to include. See lib/signals/draftRanking.ts for the ranking side.
const MAX_SEARCH_RANK = 200;
const RANKED_POSITIONS = ["QB", "RB", "WR", "TE"];

// Cron-only, same CRON_SECRET pattern as the other generate routes. Ranks
// every fantasy-relevant player via the zero-cost lib/signals/draftRanking.ts
// heuristic (real-world relevance, with preseason production as supporting
// context, not a prerequisite), then calls Claude only for the top N per
// position — same "cheap heuristic bounds who's worth an LLM call" shape as
// /api/recommendations/generate.
export async function POST(req: Request) {
  const secret = req.headers.get("x-cron-secret");
  if (!secret || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const season = body.season ? String(body.season) : String(new Date().getFullYear());

  const admin = createAdminClient();

  let playerRows: PlayerRow[];
  let statsRows: StatsRow[];
  try {
    [playerRows, statsRows] = await Promise.all([
      fetchAllPages<PlayerRow>((offset) =>
        admin
          .from("players")
          .select("sleeper_player_id, full_name, position, nfl_team, search_rank")
          .eq("active", true)
          .in("position", RANKED_POSITIONS)
          .lte("search_rank", MAX_SEARCH_RANK)
          .range(offset, offset + PAGE_SIZE - 1)
      ),
      fetchAllPages<StatsRow>((offset) =>
        admin.from("player_preseason_stats").select("*").eq("season", season).range(offset, offset + PAGE_SIZE - 1)
      ),
    ]);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load players or preseason stats." },
      { status: 500 }
    );
  }

  const statsByPlayerId = new Map(statsRows.map((r) => [r.sleeper_player_id, r]));

  const candidates: DraftCandidate[] = playerRows.map((p) => {
    const s = statsByPlayerId.get(p.sleeper_player_id);
    return {
      sleeperPlayerId: p.sleeper_player_id,
      position: p.position,
      searchRank: p.search_rank,
      stats: s
        ? {
            gamesPlayed: s.games_played,
            targets: s.targets,
            receptions: s.receptions,
            receivingYards: s.receiving_yards,
            receivingTds: s.receiving_tds,
            rushAttempts: s.rush_attempts,
            rushingYards: s.rushing_yards,
            rushingTds: s.rushing_tds,
            passAttempts: s.pass_attempts,
            passCompletions: s.pass_completions,
            passingYards: s.passing_yards,
            passingTds: s.passing_tds,
            interceptions: s.interceptions,
          }
        : ZERO_STATS,
    };
  });

  const ranked = rankDraftCandidates(candidates);
  const playersById = new Map(playerRows.map((p) => [p.sleeper_player_id, p]));

  // Keep the table representing exactly the current top-N — drop anyone
  // who fell out of ranking since the last run instead of leaving stale
  // entries behind.
  const currentIds = ranked.map((r) => r.sleeperPlayerId);
  if (currentIds.length > 0) {
    await admin
      .from("draft_board_entries")
      .delete()
      .eq("season", season)
      .not("sleeper_player_id", "in", `(${currentIds.map((id) => `"${id}"`).join(",")})`);
  }

  // Snapshot every ranked candidate's rank/score for this run, regardless of
  // cache-hit status — rank can shift purely from other players entering or
  // leaving the pool even when this player's own stats didn't change, and
  // that movement is exactly what a real "trending" feed needs. Append-only,
  // never updated in place — see supabase/migrations/0010 for why.
  if (ranked.length > 0) {
    await admin.from("draft_board_rank_history").insert(
      ranked.map((r) => ({ season, sleeper_player_id: r.sleeperPlayerId, position: r.position, rank: r.rank, score: r.score }))
    );
  }

  const { data: existingEntries } = await admin
    .from("draft_board_entries")
    .select("sleeper_player_id, stats_hash")
    .eq("season", season);
  const upToDate = new Set(
    (existingEntries ?? [])
      .filter((e) => {
        const s = statsByPlayerId.get(e.sleeper_player_id);
        const hash = s ? s.stats_hash : ZERO_STATS_HASH;
        return hash === e.stats_hash;
      })
      .map((e) => e.sleeper_player_id)
  );

  let generated = 0;
  let errors = 0;
  for (const candidate of ranked) {
    const player = playersById.get(candidate.sleeperPlayerId)!;
    const statsRow = statsByPlayerId.get(candidate.sleeperPlayerId);

    // Cache hit (stats unchanged) — still needs its rank/score refreshed in
    // case ranking shifted, even though the reasoning itself doesn't.
    if (upToDate.has(candidate.sleeperPlayerId)) {
      await admin
        .from("draft_board_entries")
        .update({ rank: candidate.rank, score: candidate.score })
        .eq("sleeper_player_id", candidate.sleeperPlayerId)
        .eq("season", season);
      continue;
    }

    try {
      const s = statsRow ?? null;
      const result = await generateDraftBlurb({
        playerName: player.full_name,
        position: candidate.position,
        team: player.nfl_team,
        season,
        searchRank: candidate.searchRank,
        gamesPlayed: s?.games_played ?? 0,
        targets: s?.targets ?? 0,
        receptions: s?.receptions ?? 0,
        receivingYards: s?.receiving_yards ?? 0,
        receivingTds: s?.receiving_tds ?? 0,
        rushAttempts: s?.rush_attempts ?? 0,
        rushingYards: s?.rushing_yards ?? 0,
        rushingTds: s?.rushing_tds ?? 0,
        passAttempts: s?.pass_attempts ?? 0,
        passCompletions: s?.pass_completions ?? 0,
        passingYards: s?.passing_yards ?? 0,
        passingTds: s?.passing_tds ?? 0,
        interceptions: s?.interceptions ?? 0,
        rank: candidate.rank,
        score: candidate.score,
      });

      const { error: upsertErr } = await admin.from("draft_board_entries").upsert(
        {
          sleeper_player_id: candidate.sleeperPlayerId,
          season,
          position: candidate.position,
          rank: candidate.rank,
          score: candidate.score,
          verdict: result.verdict,
          reasoning_markdown: result.reasoningMarkdown,
          model: result.model,
          prompt_tokens: result.promptTokens,
          completion_tokens: result.completionTokens,
          stats_hash: statsRow ? statsRow.stats_hash : ZERO_STATS_HASH,
          generated_at: new Date().toISOString(),
        },
        { onConflict: "sleeper_player_id,season" }
      );
      if (upsertErr) throw new Error(upsertErr.message);
      generated += 1;
    } catch (err) {
      console.error("draft blurb generation failed for", candidate.sleeperPlayerId, err);
      errors += 1;
    }
  }

  return NextResponse.json({
    playerRows: playerRows.length,
    statsRows: statsRows.length,
    ranked: ranked.length,
    cacheHits: upToDate.size,
    generated,
    errors,
    model: CLAUDE_MODEL,
  });
}

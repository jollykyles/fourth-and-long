import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { rankDraftCandidates, type DraftCandidate } from "@/lib/signals/draftRanking";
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
  players: { full_name: string | null; position: string | null; nfl_team: string | null } | null;
}

// Cron-only, same CRON_SECRET pattern as the other generate routes. Ranks
// every player with real preseason production via the zero-cost
// lib/signals/draftRanking.ts heuristic, then calls Claude only for the
// top N per position — same "cheap heuristic bounds who's worth an LLM
// call" shape as /api/recommendations/generate.
export async function POST(req: Request) {
  const secret = req.headers.get("x-cron-secret");
  if (!secret || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const season = body.season ? String(body.season) : String(new Date().getFullYear());

  const admin = createAdminClient();

  let statsRows: StatsRow[];
  try {
    statsRows = await fetchAllPages<StatsRow>((offset) =>
      admin
        .from("player_preseason_stats")
        .select("*, players(full_name, position, nfl_team)")
        .eq("season", season)
        .range(offset, offset + PAGE_SIZE - 1)
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load preseason stats." },
      { status: 500 }
    );
  }

  const candidates: DraftCandidate[] = statsRows
    .filter((r) => r.players?.position)
    .map((r) => ({
      sleeperPlayerId: r.sleeper_player_id,
      position: r.players!.position!,
      stats: {
        gamesPlayed: r.games_played,
        targets: r.targets,
        receptions: r.receptions,
        receivingYards: r.receiving_yards,
        receivingTds: r.receiving_tds,
        rushAttempts: r.rush_attempts,
        rushingYards: r.rushing_yards,
        rushingTds: r.rushing_tds,
        passAttempts: r.pass_attempts,
        passCompletions: r.pass_completions,
        passingYards: r.passing_yards,
        passingTds: r.passing_tds,
        interceptions: r.interceptions,
      },
    }));

  const ranked = rankDraftCandidates(candidates);
  const statsByPlayerId = new Map(statsRows.map((r) => [r.sleeper_player_id, r]));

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

  const { data: existingEntries } = await admin
    .from("draft_board_entries")
    .select("sleeper_player_id, stats_hash")
    .eq("season", season);
  const upToDate = new Set(
    (existingEntries ?? [])
      .filter((e) => {
        const stats = statsByPlayerId.get(e.sleeper_player_id);
        return stats && stats.stats_hash === e.stats_hash;
      })
      .map((e) => e.sleeper_player_id)
  );

  let generated = 0;
  let errors = 0;
  for (const candidate of ranked) {
    const statsRow = statsByPlayerId.get(candidate.sleeperPlayerId)!;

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
      const result = await generateDraftBlurb({
        playerName: statsRow.players?.full_name ?? candidate.sleeperPlayerId,
        position: candidate.position,
        team: statsRow.players?.nfl_team ?? null,
        season,
        gamesPlayed: statsRow.games_played,
        targets: statsRow.targets,
        receptions: statsRow.receptions,
        receivingYards: statsRow.receiving_yards,
        receivingTds: statsRow.receiving_tds,
        rushAttempts: statsRow.rush_attempts,
        rushingYards: statsRow.rushing_yards,
        rushingTds: statsRow.rushing_tds,
        passAttempts: statsRow.pass_attempts,
        passCompletions: statsRow.pass_completions,
        passingYards: statsRow.passing_yards,
        passingTds: statsRow.passing_tds,
        interceptions: statsRow.interceptions,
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
          stats_hash: statsRow.stats_hash,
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
    statsRows: statsRows.length,
    ranked: ranked.length,
    cacheHits: upToDate.size,
    generated,
    errors,
    model: CLAUDE_MODEL,
  });
}

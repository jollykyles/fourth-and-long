import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { scorePlayerAmbiguity, type AmbiguityInput } from "@/lib/signals/ambiguity";
import { generateRecommendation } from "@/lib/claude/generate";
import { CLAUDE_MODEL } from "@/lib/claude/client";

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
    const { data, error } = await query(offset);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return all;
}

// Cron-only batch pass: scores every signal row for this week with the
// zero-cost ambiguity heuristic, then calls Claude only for players that are
// both a genuine close call AND missing a recommendation for their current
// signal_hash (global cache — see plan's cost-control notes). Gated by
// CRON_SECRET, same as /api/players/sync and /api/signals/refresh.
//
// Deliberately doesn't run findRosterTimeshares here — that check needs a
// specific roster's players (which flex-eligible players are together on
// one team), which doesn't exist at this global, roster-agnostic pass. It
// belongs at dashboard render time instead, applied to one user's roster.
export async function POST(req: Request) {
  const secret = req.headers.get("x-cron-secret");
  if (!secret || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const season = body.season ? String(body.season) : undefined;
  const week = body.week;
  const seasonType = body.seasonType ? String(body.seasonType) : "REG";
  if (!season || !week) {
    return NextResponse.json({ error: "season and week are required." }, { status: 400 });
  }

  const admin = createAdminClient();

  let signalRows: SignalRow[];
  try {
    signalRows = await fetchAllPages<SignalRow>((offset) =>
      admin
        .from("player_weekly_signals")
        .select("*, players(full_name, position, nfl_team)")
        .eq("season", season)
        .eq("season_type", seasonType)
        .eq("week", week)
        .range(offset, offset + PAGE_SIZE - 1)
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load signals." },
      { status: 500 }
    );
  }

  const candidates = signalRows
    .filter((row) => FANTASY_RELEVANT_POSITIONS.has(row.players?.position ?? ""))
    .map((row) => ({
      row,
      ambiguity: scorePlayerAmbiguity({
        playerId: row.sleeper_player_id,
        position: row.players?.position ?? "",
        practiceWed: row.practice_wed,
        practiceThu: row.practice_thu,
        practiceFri: row.practice_fri,
        gameStatus: row.game_status,
        snapPct: row.snap_pct,
        snapPctPrevAvg: row.snap_pct_prev_avg,
      }),
    }))
    .filter((c) => c.ambiguity.isCloseCall);

  let existingRecs: { sleeper_player_id: string; signal_hash: string }[];
  try {
    existingRecs = await fetchAllPages((offset) =>
      admin
        .from("recommendations")
        .select("sleeper_player_id, signal_hash")
        .eq("season", season)
        .eq("season_type", seasonType)
        .eq("week", week)
        .range(offset, offset + PAGE_SIZE - 1)
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load existing recommendations." },
      { status: 500 }
    );
  }
  const alreadyGenerated = new Set(existingRecs.map((r) => `${r.sleeper_player_id}|${r.signal_hash}`));

  const toGenerate = candidates.filter(
    (c) => !alreadyGenerated.has(`${c.row.sleeper_player_id}|${c.row.signal_hash}`)
  );

  let generated = 0;
  let errors = 0;
  for (const { row, ambiguity } of toGenerate) {
    try {
      const result = await generateRecommendation({
        playerName: row.players?.full_name ?? row.sleeper_player_id,
        position: row.players?.position ?? "",
        team: row.players?.nfl_team ?? null,
        season,
        week,
        practiceWed: row.practice_wed,
        practiceThu: row.practice_thu,
        practiceFri: row.practice_fri,
        gameStatus: row.game_status,
        snapPct: row.snap_pct,
        snapPctPrevAvg: row.snap_pct_prev_avg,
        ambiguityReasons: ambiguity.reasons,
      });

      const { error: insertErr } = await admin.from("recommendations").insert({
        sleeper_player_id: row.sleeper_player_id,
        season,
        season_type: seasonType,
        week,
        signal_hash: row.signal_hash,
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
  }

  return NextResponse.json({
    signalRows: signalRows.length,
    closeCalls: candidates.length,
    cacheHits: candidates.length - toGenerate.length,
    generated,
    errors,
    model: CLAUDE_MODEL,
  });
}

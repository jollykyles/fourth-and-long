import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { scorePlayerAmbiguity } from "@/lib/signals/ambiguity";
import { generateRecommendation } from "@/lib/claude/generate";

// Called from both the web dashboard (cookie session) and the extension's
// background service worker (bearer token) — resolveAuthedUser handles
// either. No subscription check yet (Lemon Squeezy is a later build step),
// just "must be signed in" — this is the premium-tier call in the
// extension's free/premium split, so that gate is exactly where a real
// paywall check will eventually go. Reads/writes still go through the admin
// client because the global cache tables (players / player_weekly_signals /
// recommendations) intentionally have no RLS policies — see supabase/migrations/0001_init.sql.
//
// Serves the cached recommendation for the player's current signal_hash if
// one exists; otherwise generates it on the spot instead of waiting for the
// next /api/recommendations/generate cron pass.
export async function GET(req: Request, { params }: { params: Promise<{ playerId: string }> }) {
  const { playerId } = await params;
  const { searchParams } = new URL(req.url);
  const season = searchParams.get("season");
  const weekParam = searchParams.get("week");
  const seasonType = searchParams.get("seasonType") ?? "REG";
  if (!season || !weekParam) {
    return NextResponse.json({ error: "season and week query params are required." }, { status: 400 });
  }
  const week = Number(weekParam);

  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();

  const { data: signalRow, error: signalErr } = await admin
    .from("player_weekly_signals")
    .select("*, players(full_name, position, nfl_team)")
    .eq("sleeper_player_id", playerId)
    .eq("season", season)
    .eq("season_type", seasonType)
    .eq("week", week)
    .maybeSingle();

  if (signalErr) return NextResponse.json({ error: signalErr.message }, { status: 500 });
  if (!signalRow) return NextResponse.json({ recommendation: null, isCloseCall: false });

  const ambiguity = scorePlayerAmbiguity({
    playerId,
    position: signalRow.players?.position ?? "",
    practiceWed: signalRow.practice_wed,
    practiceThu: signalRow.practice_thu,
    practiceFri: signalRow.practice_fri,
    gameStatus: signalRow.game_status,
    snapPct: signalRow.snap_pct,
    snapPctPrevAvg: signalRow.snap_pct_prev_avg,
  });

  if (!ambiguity.isCloseCall) {
    return NextResponse.json({ recommendation: null, isCloseCall: false });
  }

  const { data: existing } = await admin
    .from("recommendations")
    .select("*")
    .eq("sleeper_player_id", playerId)
    .eq("season", season)
    .eq("season_type", seasonType)
    .eq("week", week)
    .eq("signal_hash", signalRow.signal_hash)
    .maybeSingle();

  if (existing) {
    return NextResponse.json({ recommendation: existing, isCloseCall: true, cacheHit: true });
  }

  try {
    const result = await generateRecommendation({
      playerName: signalRow.players?.full_name ?? playerId,
      position: signalRow.players?.position ?? "",
      team: signalRow.players?.nfl_team ?? null,
      season,
      week,
      practiceWed: signalRow.practice_wed,
      practiceThu: signalRow.practice_thu,
      practiceFri: signalRow.practice_fri,
      gameStatus: signalRow.game_status,
      snapPct: signalRow.snap_pct,
      snapPctPrevAvg: signalRow.snap_pct_prev_avg,
      ambiguityReasons: ambiguity.reasons,
    });

    const { data: inserted, error: insertErr } = await admin
      .from("recommendations")
      .insert({
        sleeper_player_id: playerId,
        season,
        season_type: seasonType,
        week,
        signal_hash: signalRow.signal_hash,
        is_close_call: true,
        verdict: result.verdict,
        reasoning_markdown: result.reasoningMarkdown,
        model: result.model,
        prompt_tokens: result.promptTokens,
        completion_tokens: result.completionTokens,
      })
      .select("*")
      .single();
    if (insertErr) throw new Error(insertErr.message);

    return NextResponse.json({ recommendation: inserted, isCloseCall: true, cacheHit: false });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't generate a recommendation." },
      { status: 500 }
    );
  }
}

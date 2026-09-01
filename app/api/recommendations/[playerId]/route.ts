import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { scorePlayerAmbiguity } from "@/lib/signals/ambiguity";
import { getNewsFingerprints } from "@/lib/signals/newsFingerprint";
import { generateRecommendation } from "@/lib/claude/generate";
import { isRateLimited } from "@/lib/rateLimit/inMemory";

// Called from both the web dashboard (cookie session) and the extension's
// background service worker (bearer token) — resolveAuthedUser handles
// either. Free for every signed-in user by product decision (confirmed
// with the user directly, 2026-09-02) — the dashboard's "Close call"
// button that hits this route has no entitlement gate in the UI either,
// and gating the backend now would silently take away something free
// users already have. What WAS a real gap (found in a general audit): no
// protection at all against a buggy request loop or a single user
// hammering this route driving unbounded Claude spend on the cache-miss
// path below — GEN_RATE_LIMIT guards exactly that, without touching who
// has access. Reads/writes still go through the admin client because the
// global cache tables (players / player_weekly_signals / recommendations)
// intentionally have no RLS policies — see supabase/migrations/0001_init.sql.
const GEN_RATE_LIMIT_MAX = 20;
const GEN_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
//
// Serves the cached recommendation for the player's current (signal_hash,
// news_fingerprint) pair if one exists; otherwise generates it on the spot
// instead of waiting for the next cron pass. Must compute news_fingerprint
// identically to app/api/cron/autopilot-run/route.ts's path (both go
// through lib/signals/newsFingerprint.ts's getNewsFingerprints — never
// re-derive this independently) or the two become disagreeing writers to
// the same recommendations cache.
export async function GET(req: Request, { params }: { params: Promise<{ playerId: string }> }) {
  const { playerId } = await params;
  const { searchParams } = new URL(req.url);
  const season = searchParams.get("season");
  const weekParam = searchParams.get("week");
  const seasonType = searchParams.get("seasonType") ?? "REG";
  // Optional — the caller (dashboard/extension) already resolved this
  // exact player's ESPN id from the same live roster read that gave it a
  // sleeper_player_id to call this route with in the first place. Absent
  // for a past-season/non-roster view, in which case this player just gets
  // no news coverage, matching this phase's stated scope.
  const espnPlayerIdParam = searchParams.get("espnPlayerId");
  const espnPlayerId = espnPlayerIdParam ? Number(espnPlayerIdParam) : null;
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

  const newsFingerprints =
    espnPlayerId !== null && Number.isFinite(espnPlayerId) ? await getNewsFingerprints([espnPlayerId]) : new Map();
  const news = espnPlayerId !== null ? newsFingerprints.get(espnPlayerId) : undefined;

  // Prior week's usage — see ambiguity.ts's own comment on why this is a
  // separate fetch from snap_pct_prev_avg's intra-week trailing average.
  const { data: prevWeekUsageRow } =
    week > 1
      ? await admin
          .from("player_weekly_signals")
          .select("targets, redzone_touches")
          .eq("sleeper_player_id", playerId)
          .eq("season", season)
          .eq("season_type", seasonType)
          .eq("week", week - 1)
          .maybeSingle()
      : { data: null };

  const ambiguity = scorePlayerAmbiguity({
    playerId,
    position: signalRow.players?.position ?? "",
    gameStatus: signalRow.game_status,
    snapPct: signalRow.snap_pct,
    snapPctPrevAvg: signalRow.snap_pct_prev_avg,
    recentNewsHeadline: news?.headline ?? null,
    targets: signalRow.targets,
    targetsPrevWeek: prevWeekUsageRow?.targets ?? null,
    redzoneTouches: signalRow.redzone_touches,
    redzoneTouchesPrevWeek: prevWeekUsageRow?.redzone_touches ?? null,
  });

  if (!ambiguity.isCloseCall) {
    return NextResponse.json({ recommendation: null, isCloseCall: false });
  }

  const nflTeam = signalRow.players?.nfl_team ?? null;
  const [{ data: oddsRow }, { data: weatherRow }] = nflTeam
    ? await Promise.all([
        admin
          .from("team_week_odds")
          .select("spread, total")
          .eq("season", season)
          .eq("season_type", seasonType)
          .eq("week", week)
          .eq("nfl_team", nflTeam)
          .maybeSingle(),
        admin
          .from("game_weather")
          .select("is_dome, temperature_f, wind_mph, precipitation_chance")
          .eq("season", season)
          .eq("season_type", seasonType)
          .eq("week", week)
          .eq("nfl_team", nflTeam)
          .maybeSingle(),
      ])
    : [{ data: null }, { data: null }];

  const newsFingerprint = news?.fingerprint ?? null;
  let existingQuery = admin
    .from("recommendations")
    .select("*")
    .eq("sleeper_player_id", playerId)
    .eq("season", season)
    .eq("season_type", seasonType)
    .eq("week", week)
    .eq("signal_hash", signalRow.signal_hash);
  existingQuery = newsFingerprint === null ? existingQuery.is("news_fingerprint", null) : existingQuery.eq("news_fingerprint", newsFingerprint);
  const { data: existing } = await existingQuery.maybeSingle();

  if (existing) {
    return NextResponse.json({ recommendation: existing, isCloseCall: true, cacheHit: true });
  }

  // Only the cache-miss path below ever calls Claude — every request that
  // hit `existing` above already returned. Gating here (not at the top of
  // the route) means normal cached reads, which is most traffic since the
  // daily batch pass already pre-generates most close calls, are never
  // rate-limited at all.
  if (isRateLimited(authed.userId, GEN_RATE_LIMIT_MAX, GEN_RATE_LIMIT_WINDOW_MS)) {
    return NextResponse.json({ error: "Too many recommendation requests — try again in a bit." }, { status: 429 });
  }

  try {
    const recentNews = news ? `${news.headline}${news.story ? ` ${news.story}` : ""}` : null;
    const result = await generateRecommendation({
      playerName: signalRow.players?.full_name ?? playerId,
      position: signalRow.players?.position ?? "",
      team: signalRow.players?.nfl_team ?? null,
      season,
      week,
      gameStatus: signalRow.game_status,
      injuryNote: signalRow.injury_note,
      snapPct: signalRow.snap_pct,
      snapPctPrevAvg: signalRow.snap_pct_prev_avg,
      targets: signalRow.targets,
      targetsPrevWeek: prevWeekUsageRow?.targets ?? null,
      redzoneTouches: signalRow.redzone_touches,
      redzoneTouchesPrevWeek: prevWeekUsageRow?.redzone_touches ?? null,
      ambiguityReasons: ambiguity.reasons,
      recentNews,
      spread: oddsRow?.spread ?? null,
      gameTotal: oddsRow?.total ?? null,
      isDome: weatherRow?.is_dome ?? false,
      temperatureF: weatherRow?.temperature_f ?? null,
      windMph: weatherRow?.wind_mph ?? null,
      precipitationChance: weatherRow?.precipitation_chance ?? null,
    });

    const { data: inserted, error: insertErr } = await admin
      .from("recommendations")
      .insert({
        sleeper_player_id: playerId,
        season,
        season_type: seasonType,
        week,
        signal_hash: signalRow.signal_hash,
        news_fingerprint: newsFingerprint,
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

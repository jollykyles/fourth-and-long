import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getNflState } from "@/lib/sleeper/client";
import { scorePlayerAmbiguity } from "@/lib/signals/ambiguity";
import { getNewsFingerprints } from "@/lib/signals/newsFingerprint";

export interface VerdictTrend {
  trend: "up" | "down";
  reason: string;
}

export interface CloseCallResult {
  closeCallIds: Set<string>;
  // Sibling to closeCallIds, not folded into it — a trend is about a
  // verdict having genuinely CHANGED (comparing the two most recent
  // recommendation rows), independent of whether the current state also
  // happens to be a close call right now. `reason` is that pair's most
  // recent reasoning_markdown as-is — already references any driving news
  // item via lib/claude/prompts.ts's prompt change, nothing new to write.
  trends: Map<string, VerdictTrend>;
  signalsSeason: string | null;
  signalsWeek: number | null;
  signalsSeasonType: string | null;
}

// Sleeper's nflState uses "pre"/"regular"/"post"/"off"; our schema (and
// Sportradar's own API) uses "PRE"/"REG"/"PST" — see
// supabase/migrations/0005_season_type.sql for why this needs its own
// column at all (a preseason "week 2" and a regular-season "week 2" are
// unrelated weeks that happen to share a number).
export const SLEEPER_TO_SCHEMA_SEASON_TYPE: Record<string, string> = { pre: "PRE", regular: "REG", post: "PST" };

const VERDICT_RANK: Record<string, number> = { sit: 0, "flex-toss-up": 1, start: 2 };

// Shared by the web dashboard's roster route and the extension's
// roster-flags route — given a set of already-resolved sleeper_player_ids,
// flags which ones are a genuine close call this week, and which ones just
// had their verdict change (the up/down arrow signal). Flags for the live
// current NFL week during preseason or regular season (real practice
// reports and game statuses exist for both — preseason ones just carry
// less fantasy weight, not zero). Never flags anything in the off-season or
// postseason: signals only get populated going forward from today, so
// there's nothing meaningful to score outside an active week. `season`, if
// passed, additionally requires the caller's own notion of "current
// season" (e.g. a connected league's season) to match — used by the roster
// route, which can be viewing a past season on purpose.
export async function computeCloseCallFlags(
  players: Array<{ sleeperPlayerId: string | null; espnPlayerId?: number | null; position: string | null }>,
  options?: { season?: string }
): Promise<CloseCallResult> {
  const empty: CloseCallResult = {
    closeCallIds: new Set(),
    trends: new Map(),
    signalsSeason: null,
    signalsWeek: null,
    signalsSeasonType: null,
  };

  const resolvedIds = players.map((p) => p.sleeperPlayerId).filter((id): id is string => id !== null);
  if (resolvedIds.length === 0) return empty;

  const nflState = await getNflState();
  const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];
  if (!seasonType) return empty; // post-season / off-season — nothing to flag
  if (options?.season && options.season !== nflState.season) return empty;

  const admin = createAdminClient();

  // Only players the caller could resolve an espnPlayerId for get news
  // coverage — matches this phase's stated scope (Auto-Pilot-managed
  // rosters, where that id is already known from the same live roster
  // read that produced this function's `players` input).
  const espnIdBySleeperId = new Map(
    players.filter((p): p is { sleeperPlayerId: string; espnPlayerId: number; position: string | null } => p.sleeperPlayerId !== null && typeof p.espnPlayerId === "number").map((p) => [p.sleeperPlayerId, p.espnPlayerId])
  );
  const newsFingerprints = await getNewsFingerprints([...espnIdBySleeperId.values()]);

  const { data: signalRows } = await admin
    .from("player_weekly_signals")
    .select("sleeper_player_id, game_status, snap_pct, snap_pct_prev_avg, targets, redzone_touches")
    .eq("season", nflState.season)
    .eq("season_type", seasonType)
    .eq("week", nflState.week)
    .in("sleeper_player_id", resolvedIds);

  // Prior week's usage — see ambiguity.ts's own comment on why this is a
  // separate fetch from snap_pct_prev_avg's intra-week trailing average.
  const { data: prevWeekUsageRows } =
    nflState.week > 1
      ? await admin
          .from("player_weekly_signals")
          .select("sleeper_player_id, targets, redzone_touches")
          .eq("season", nflState.season)
          .eq("season_type", seasonType)
          .eq("week", nflState.week - 1)
          .in("sleeper_player_id", resolvedIds)
      : { data: [] };
  const prevWeekUsageByPlayer = new Map((prevWeekUsageRows ?? []).map((r) => [r.sleeper_player_id, r]));

  const positionById = new Map(players.map((p) => [p.sleeperPlayerId, p.position]));
  const closeCallIds = new Set<string>();
  for (const row of signalRows ?? []) {
    const espnPlayerId = espnIdBySleeperId.get(row.sleeper_player_id);
    const news = espnPlayerId !== undefined ? newsFingerprints.get(espnPlayerId) : undefined;
    const prevWeekUsage = prevWeekUsageByPlayer.get(row.sleeper_player_id);
    const ambiguity = scorePlayerAmbiguity({
      playerId: row.sleeper_player_id,
      position: positionById.get(row.sleeper_player_id) ?? "",
      gameStatus: row.game_status,
      snapPct: row.snap_pct,
      snapPctPrevAvg: row.snap_pct_prev_avg,
      recentNewsHeadline: news?.headline ?? null,
      targets: row.targets,
      targetsPrevWeek: prevWeekUsage?.targets ?? null,
      redzoneTouches: row.redzone_touches,
      redzoneTouchesPrevWeek: prevWeekUsage?.redzone_touches ?? null,
    });
    if (ambiguity.isCloseCall) closeCallIds.add(row.sleeper_player_id);
  }

  // Up to the 2 most recent recommendation rows per player this week —
  // fetched in application code (sorted desc, first 2 kept per player)
  // rather than a SQL window function, matching how "latest N per group"
  // is already done elsewhere in this codebase.
  const { data: recentRecs } = await admin
    .from("recommendations")
    .select("sleeper_player_id, verdict, reasoning_markdown, generated_at")
    .eq("season", nflState.season)
    .eq("season_type", seasonType)
    .eq("week", nflState.week)
    .in("sleeper_player_id", resolvedIds)
    .order("generated_at", { ascending: false });

  const trends = new Map<string, VerdictTrend>();
  const seenCountByPlayer = new Map<string, number>();
  const latestByPlayer = new Map<string, { verdict: string | null; reasoning_markdown: string }>();
  for (const row of recentRecs ?? []) {
    const seen = seenCountByPlayer.get(row.sleeper_player_id) ?? 0;
    if (seen === 0) {
      latestByPlayer.set(row.sleeper_player_id, { verdict: row.verdict, reasoning_markdown: row.reasoning_markdown });
      seenCountByPlayer.set(row.sleeper_player_id, 1);
      continue;
    }
    if (seen !== 1) continue; // already have both latest + prior for this player
    seenCountByPlayer.set(row.sleeper_player_id, 2);
    const latest = latestByPlayer.get(row.sleeper_player_id);
    if (!latest?.verdict || !row.verdict) continue;
    const latestRank = VERDICT_RANK[latest.verdict];
    const priorRank = VERDICT_RANK[row.verdict];
    if (latestRank === undefined || priorRank === undefined || latestRank === priorRank) continue;
    trends.set(row.sleeper_player_id, {
      trend: latestRank > priorRank ? "up" : "down",
      reason: latest.reasoning_markdown,
    });
  }

  return {
    closeCallIds,
    trends,
    signalsSeason: nflState.season,
    signalsWeek: nflState.week,
    signalsSeasonType: seasonType,
  };
}

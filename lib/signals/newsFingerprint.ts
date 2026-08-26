import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getPlayerNews } from "@/lib/espn/news";

// Fully ESPN-id-native — no sleeper_player_id anywhere in this file. See
// supabase/migrations/0018_player_news_events.sql's own comment for why:
// the standing direction is ESPN-only, and this table is new enough to not
// carry forward the legacy sleeper-id-keyed signals pipeline's dependency.
// Where the still-sleeper-id-keyed recommendation pipeline needs to read
// this, that's a transient per-request lookup at the call site (see
// lib/recommendations/generate.ts), not anything this file needs to know
// about.

const RECENCY_WINDOW_DAYS = 4;

// Only Rotowire items are treated as fantasy-relevant beat-writer updates
// (confirmed live: this is where real injury/practice-report news shows
// up) — "Story"/"Media" items are broader articles, not the kind of
// specific, dated update that should drive a verdict change.
const RELEVANT_NEWS_TYPE = "Rotowire";

// Confirmed live: a single real injury event produced three separate
// Rotowire items within ~90 minutes as the story developed. Only the most
// recent one per player is kept — concatenating all of them would read as
// noise to both the ambiguity heuristic and the Claude prompt.
export async function refreshPlayerNews(espnPlayerIds: number[]): Promise<void> {
  const uniqueIds = [...new Set(espnPlayerIds)];
  if (uniqueIds.length === 0) return;

  const items = await getPlayerNews(uniqueIds);
  const cutoff = Date.now() - RECENCY_WINDOW_DAYS * 24 * 60 * 60 * 1000;

  const mostRecentByPlayer = new Map<number, (typeof items)[number]>();
  for (const item of items) {
    if (item.type !== RELEVANT_NEWS_TYPE) continue;
    const publishedMs = new Date(item.published).getTime();
    if (Number.isNaN(publishedMs) || publishedMs < cutoff) continue;
    const existing = mostRecentByPlayer.get(item.espnPlayerId);
    if (!existing || publishedMs > new Date(existing.published).getTime()) {
      mostRecentByPlayer.set(item.espnPlayerId, item);
    }
  }
  if (mostRecentByPlayer.size === 0) return;

  const admin = createAdminClient();
  const rows = [...mostRecentByPlayer.values()].map((item) => ({
    espn_player_id: item.espnPlayerId,
    espn_news_id: item.espnNewsId,
    headline: item.headline,
    story: item.story,
    published: item.published,
  }));
  const { error } = await admin.from("player_news_events").upsert(rows, { onConflict: "espn_player_id,espn_news_id" });
  if (error) throw new Error(error.message);
}

export interface NewsFingerprint {
  fingerprint: string;
  headline: string;
  story: string | null;
}

// The one place anything downstream reads player_news_events — never let a
// caller re-derive this independently (see lib/recommendations/generate.ts
// and app/api/recommendations/[playerId]/route.ts, the two places that
// must agree on the exact same fingerprint for the exact same player at
// the exact same moment, or they become disagreeing writers to the shared
// `recommendations` cache).
export async function getNewsFingerprints(espnPlayerIds: number[]): Promise<Map<number, NewsFingerprint>> {
  const result = new Map<number, NewsFingerprint>();
  const uniqueIds = [...new Set(espnPlayerIds)];
  if (uniqueIds.length === 0) return result;

  const cutoff = new Date(Date.now() - RECENCY_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("player_news_events")
    .select("espn_player_id, espn_news_id, headline, story, published")
    .in("espn_player_id", uniqueIds)
    .gte("published", cutoff)
    .order("published", { ascending: true });
  if (error) throw new Error(error.message);

  // Ascending order + plain overwrite-on-duplicate-key means the LAST
  // (most recent) row per player naturally wins — same pattern relied on
  // elsewhere in this codebase for "latest row per key" via a Map.
  for (const row of data ?? []) {
    result.set(row.espn_player_id, {
      fingerprint: String(row.espn_news_id),
      headline: row.headline,
      story: row.story,
    });
  }
  return result;
}

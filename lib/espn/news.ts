import "server-only";

// A genuinely different host and API family from everything else in
// lib/espn/ (site.api.espn.com, not lm-api-reads/-writes/-communication)
// — ESPN's general sports-content API, not the fantasy league API.
// Confirmed via a real captured browse of the "Player News" page: no
// espn_s2/SWID cookie needed at all, just a batch of playerId query
// params. This is real beat-writer/wire-service content (Rotowire is the
// most common source seen), not a fabricated summary — headline/story
// are ESPN's own text, passed through as-is.
const NEWS_BASE_URL = "https://site.api.espn.com/apis/fantasy/v2/games/ffl/news/players";

interface EspnNewsResponse {
  feed?: Array<{
    id?: number;
    playerId?: number;
    type: string; // "Rotowire" (short factual update) | "Story" | "Media" (broader articles) — confirmed values, not exhaustive
    headline: string;
    description?: string;
    story?: string;
    published: string; // ISO
  }>;
}

export interface PlayerNewsItem {
  espnPlayerId: number;
  // ESPN's own item id — confirmed live and stable across repeated fetches
  // (a real dedup key, not a guess). One real injury event produced three
  // separate Rotowire items within ~90 minutes as the story developed, each
  // with its own id — see lib/signals/newsFingerprint.ts, which is what
  // actually needs this to dedupe/pick "the most recent one" correctly.
  espnNewsId: number;
  type: string;
  headline: string;
  story: string | null;
  published: string;
}

// No auth param — this endpoint needs none, confirmed by the real capture
// (no Cookie header sent at all). Batches every requested id into one
// call, same as the page itself does.
export async function getPlayerNews(espnPlayerIds: number[]): Promise<PlayerNewsItem[]> {
  if (espnPlayerIds.length === 0) return [];
  const params = espnPlayerIds.map((id) => `playerId=${id}`).join("&");
  const res = await fetch(`${NEWS_BASE_URL}?${params}`, {
    cache: "no-store",
    headers: { accept: "*/*" },
  });
  if (!res.ok) throw new Error(`ESPN player-news fetch failed: ${res.status}`);
  const data = (await res.json()) as EspnNewsResponse;

  const items: PlayerNewsItem[] = [];
  for (const item of data.feed ?? []) {
    if (typeof item.playerId !== "number" || typeof item.id !== "number") continue;
    items.push({
      espnPlayerId: item.playerId,
      espnNewsId: item.id,
      type: item.type,
      headline: item.headline,
      story: item.story ?? item.description ?? null,
      published: item.published,
    });
  }
  return items;
}

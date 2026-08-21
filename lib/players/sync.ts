import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAllPlayers } from "@/lib/sleeper/client";
import { withRetry } from "@/lib/supabase/withRetry";

// Refreshes the global `players` cache from Sleeper's full player
// dictionary. Sleeper's own guidance is to call that endpoint at most once a
// day. Extracted out of app/api/players/sync/route.ts so
// app/api/cron/autopilot-run/route.ts can call it directly — see
// lib/recommendations/generate.ts's identical comment on why a direct
// function call beats a self-fetch here.
const BATCH_SIZE = 500;

export async function syncPlayers(): Promise<{ upserted: number }> {
  const admin = createAdminClient();
  const allPlayers = await getAllPlayers();

  // Team defenses (and a handful of other entries) carry no full_name at
  // all from Sleeper — only first_name/last_name ("New England" /
  // "Patriots") — confirmed against the real dictionary. Falling back the
  // same way the roster routes already do keeps them from being silently
  // dropped from the cache entirely.
  const rows = Object.values(allPlayers)
    .map((p) => ({
      sleeper_player_id: p.player_id,
      full_name: p.full_name ?? `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
      position: p.position,
      nfl_team: p.team,
      injury_status: p.injury_status,
      fantasy_positions: p.fantasy_positions,
      active: p.active,
      search_rank: p.search_rank,
      updated_at: new Date().toISOString(),
    }))
    .filter((p) => p.full_name);

  let upserted = 0;
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    // See lib/supabase/withRetry.ts — this loop (~25 sequential requests
    // for the full Sleeper dictionary) is the exact shape that reproduced
    // a transient connection-pool failure in testing.
    const { error } = await withRetry(() => admin.from("players").upsert(batch, { onConflict: "sleeper_player_id" }));
    if (error) throw new Error(error.message);
    upserted += batch.length;
  }

  return { upserted };
}

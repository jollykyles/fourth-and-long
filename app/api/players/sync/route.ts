import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAllPlayers } from "@/lib/sleeper/client";

// Cron-only: refreshes the global `players` cache from Sleeper's full player
// dictionary. Sleeper's own guidance is to call that endpoint at most once a
// day — gated by CRON_SECRET so nothing user-facing can trigger it, whether
// that ends up being Vercel Cron or (for now, pre-deploy) an external
// scheduler hitting this route with the shared secret.
const BATCH_SIZE = 500;

export async function POST(req: Request) {
  const secret = req.headers.get("x-cron-secret");
  if (!secret || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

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
    const { error } = await admin.from("players").upsert(batch, { onConflict: "sleeper_player_id" });
    if (error) {
      return NextResponse.json({ error: error.message, upserted }, { status: 500 });
    }
    upserted += batch.length;
  }

  return NextResponse.json({ upserted });
}

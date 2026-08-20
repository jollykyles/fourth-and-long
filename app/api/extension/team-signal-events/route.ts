import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { createAdminClient } from "@/lib/supabase/admin";

const MAX_EVENTS = 30;

const METRIC_LABEL: Record<string, string> = {
  practice_wed: "Wednesday practice",
  practice_thu: "Thursday practice",
  practice_fri: "Friday practice",
  game_status: "Game status",
  snap_pct: "Snap share",
  close_call: "Close call",
};

interface RequestBody {
  sleeperPlayerIds?: string[];
  season?: string;
}

// Bearer-token-authed. The caller (extension) already has its roster's
// resolved sleeper_player_ids on hand from roster-flags, so this takes them
// directly rather than re-deriving the roster server-side — same shape of
// tradeoff roster-flags itself makes for name/team/position. Timestamped,
// real, per-player changes only (see lib/signals/playerSignalEvents.ts) —
// never a fabricated headline, same discipline as draft-insights.
export async function POST(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = (await req.json().catch(() => null)) as RequestBody | null;
  const sleeperPlayerIds = body?.sleeperPlayerIds?.filter((id): id is string => typeof id === "string") ?? [];
  const season = body?.season ?? String(new Date().getFullYear());

  if (sleeperPlayerIds.length === 0) {
    return NextResponse.json({ events: [] });
  }

  const admin = createAdminClient();
  const { data: eventRows, error } = await admin
    .from("player_signal_events")
    .select("sleeper_player_id, metric, previous_value, new_value, recorded_at")
    .eq("season", season)
    .in("sleeper_player_id", sleeperPlayerIds)
    .order("recorded_at", { ascending: false })
    .limit(MAX_EVENTS);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const rows = eventRows ?? [];
  const ids = [...new Set(rows.map((r) => r.sleeper_player_id))];
  const { data: playerRows } = ids.length
    ? await admin.from("players").select("sleeper_player_id, full_name").in("sleeper_player_id", ids)
    : { data: [] };
  const nameById = new Map((playerRows ?? []).map((p) => [p.sleeper_player_id, p.full_name]));

  const events = rows.map((r) => ({
    sleeperPlayerId: r.sleeper_player_id,
    name: nameById.get(r.sleeper_player_id) ?? r.sleeper_player_id,
    metric: r.metric,
    metricLabel: METRIC_LABEL[r.metric] ?? r.metric,
    previousValue: r.previous_value,
    newValue: r.new_value,
    recordedAt: r.recorded_at,
  }));

  return NextResponse.json({ events });
}

import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { createAdminClient } from "@/lib/supabase/admin";

const MIN_MEANINGFUL_DELTA = 2;
const MAX_MOVERS = 20;

interface HistoryRow {
  sleeper_player_id: string;
  position: string;
  rank: number;
  recorded_at: string;
}

// Bearer-token-authed. Real, league-wide "who's trending" feed — sourced
// from draft_board_rank_history, which /api/draft-board/generate appends to
// on every run (see supabase/migrations/0010). Deliberately NOT an injury
// or news feed: this project doesn't have a real sports-news data source
// wired in (Sportradar's official injury/practice-report endpoint is
// confirmed empty during preseason — see lib/signals/preseasonStats.ts's
// comment — and no separate news API is integrated), so this only ever
// reports real rank movement between two actual generation runs, never
// fabricated narrative.
export async function GET(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const season = searchParams.get("season") ?? String(new Date().getFullYear());

  const admin = createAdminClient();

  // Find the two most recent distinct runs (a run = a batch of rows sharing
  // recorded_at, written together by one generate call) — comparing across
  // runs, not just any two rows, since a player who dropped out of a run
  // shouldn't be silently skipped in the comparison.
  const { data: recentRows, error: recentErr } = await admin
    .from("draft_board_rank_history")
    .select("recorded_at")
    .eq("season", season)
    .order("recorded_at", { ascending: false })
    .limit(500);
  if (recentErr) return NextResponse.json({ error: recentErr.message }, { status: 500 });

  const distinctRuns = [...new Set((recentRows ?? []).map((r) => r.recorded_at))];
  if (distinctRuns.length < 2) {
    return NextResponse.json({
      movers: [],
      runsRecorded: distinctRuns.length,
      message:
        distinctRuns.length === 0
          ? "No rank history yet."
          : "Only one draft board run recorded so far — trend data will start showing once the board regenerates again.",
    });
  }

  const [latestRunAt, previousRunAt] = distinctRuns;

  const { data: historyRows, error: historyErr } = await admin
    .from("draft_board_rank_history")
    .select("sleeper_player_id, position, rank, recorded_at")
    .eq("season", season)
    .in("recorded_at", [latestRunAt, previousRunAt]);
  if (historyErr) return NextResponse.json({ error: historyErr.message }, { status: 500 });

  const latestByPlayer = new Map<string, HistoryRow>();
  const previousByPlayer = new Map<string, HistoryRow>();
  for (const row of (historyRows ?? []) as HistoryRow[]) {
    if (row.recorded_at === latestRunAt) latestByPlayer.set(row.sleeper_player_id, row);
    else previousByPlayer.set(row.sleeper_player_id, row);
  }

  const movers: {
    sleeperPlayerId: string;
    position: string;
    currentRank: number;
    previousRank: number;
    delta: number;
  }[] = [];
  for (const [id, latest] of latestByPlayer) {
    const previous = previousByPlayer.get(id);
    if (!previous) continue;
    const delta = previous.rank - latest.rank; // positive = climbed (rank number went down)
    if (Math.abs(delta) < MIN_MEANINGFUL_DELTA) continue;
    movers.push({ sleeperPlayerId: id, position: latest.position, currentRank: latest.rank, previousRank: previous.rank, delta });
  }
  movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const top = movers.slice(0, MAX_MOVERS);

  const ids = top.map((m) => m.sleeperPlayerId);
  const { data: playerRows } = ids.length
    ? await admin.from("players").select("sleeper_player_id, full_name, nfl_team").in("sleeper_player_id", ids)
    : { data: [] };
  const playersById = new Map((playerRows ?? []).map((p) => [p.sleeper_player_id, p]));

  const result = top.map((m) => {
    const player = playersById.get(m.sleeperPlayerId);
    return {
      sleeperPlayerId: m.sleeperPlayerId,
      name: player?.full_name ?? m.sleeperPlayerId,
      team: player?.nfl_team ?? null,
      position: m.position,
      currentRank: m.currentRank,
      previousRank: m.previousRank,
      delta: m.delta,
    };
  });

  return NextResponse.json({ movers: result, runsRecorded: distinctRuns.length, latestRunAt, previousRunAt });
}

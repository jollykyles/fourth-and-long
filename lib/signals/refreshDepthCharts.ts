import "server-only";
import { getTeamDepthChart } from "@/lib/espn/depthCharts";
import { allEspnProTeamIds, espnProTeamIdToSleeperAbbr } from "@/lib/espn/proTeams";
import { createAdminClient } from "@/lib/supabase/admin";
import { mapWithConcurrency } from "@/lib/concurrency";

// No whole-league bulk endpoint exists for depth charts (unlike injuries)
// — one real HTTP call per team, bounded concurrency so this doesn't fire
// 32 requests at once at an unauthenticated public host.
const FETCH_CONCURRENCY = 8;

export interface RefreshDepthChartsResult {
  teamsFetched: number;
  rowsWritten: number;
}

export async function refreshDepthCharts(): Promise<RefreshDepthChartsResult> {
  const admin = createAdminClient();
  const teamIds = allEspnProTeamIds();
  // One shared timestamp for every row this run writes — lets the cleanup
  // step below identify "stale" purely by fetched_at being older than
  // this run, rather than needing to know which exact rows are stale.
  const runTimestamp = new Date().toISOString();

  // Tracks which teams actually succeeded this round, separately from the
  // flat row list — needed below to clear stale ranks only for a team
  // whose fetch genuinely succeeded, never for one that merely failed
  // this round (that team's last-good data should stay untouched, same
  // best-effort discipline the try/catch below already has).
  const succeededAbbrs: string[] = [];

  const perTeam = await mapWithConcurrency(teamIds, FETCH_CONCURRENCY, async (proTeamId) => {
    const abbr = espnProTeamIdToSleeperAbbr(proTeamId);
    if (!abbr) return [];
    try {
      const entries = await getTeamDepthChart(proTeamId);
      succeededAbbrs.push(abbr);
      return entries.map((e) => ({
        nfl_team: abbr,
        position: e.position,
        depth_rank: e.depthRank,
        espn_player_id: e.espnPlayerId,
        player_name: e.name,
        fetched_at: runTimestamp,
      }));
    } catch (err) {
      // One team's fetch failing (a transient blip against a public,
      // unauthenticated host) shouldn't take down the other 31 — same
      // best-effort discipline as lib/odds/refreshOdds.ts's unmatched-name
      // handling.
      console.error(`refreshDepthCharts: team ${proTeamId} (${abbr}) failed`, err);
      return [];
    }
  });

  const rows = perTeam.flat();
  if (rows.length > 0) {
    const { error } = await admin.from("team_depth_charts").upsert(rows, { onConflict: "nfl_team,position,depth_rank" });
    if (error) throw new Error(`Failed to upsert team_depth_charts: ${error.message}`);
  }

  // Real gap found 2026-10-08: upsert alone never removes a row whose
  // (team, position, depth_rank) simply isn't in this round's fetch
  // anymore — if a team's real depth chart shrinks (a bench player cut/
  // released), the old row at that rank lingered in the DB indefinitely
  // with a stale name/id. Runs AFTER the upsert above, not before —
  // deleting first and upserting second would mean a failure partway
  // through genuinely loses data (a team's depth chart emptied with
  // nothing written back); this ordering means the worst case of a
  // failure here is just the original bug (a stale row lingers one more
  // cycle), never new data loss. Scoped to ONLY teams that succeeded this
  // round, and ONLY rows strictly older than this run's own writes (never
  // the rows just upserted above) via the shared runTimestamp.
  if (succeededAbbrs.length > 0) {
    const { error: deleteError } = await admin
      .from("team_depth_charts")
      .delete()
      .in("nfl_team", succeededAbbrs)
      .lt("fetched_at", runTimestamp);
    if (deleteError) throw new Error(`Failed to clear stale team_depth_charts rows: ${deleteError.message}`);
  }

  return { teamsFetched: teamIds.length, rowsWritten: rows.length };
}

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

  const perTeam = await mapWithConcurrency(teamIds, FETCH_CONCURRENCY, async (proTeamId) => {
    const abbr = espnProTeamIdToSleeperAbbr(proTeamId);
    if (!abbr) return [];
    try {
      const entries = await getTeamDepthChart(proTeamId);
      return entries.map((e) => ({
        nfl_team: abbr,
        position: e.position,
        depth_rank: e.depthRank,
        espn_player_id: e.espnPlayerId,
        player_name: e.name,
        fetched_at: new Date().toISOString(),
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

  return { teamsFetched: teamIds.length, rowsWritten: rows.length };
}

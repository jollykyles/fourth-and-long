import "server-only";

// A genuinely different host/API family again (site.api.espn.com, same
// family as lib/espn/news.ts and lib/espn/injuries.ts). Confirmed via a
// real unauthenticated call, one request per team (no whole-league bulk
// endpoint exists for this one, unlike injuries) — this is what backs
// espn.com's own "Depth Chart" team page. Confirmed live: this endpoint's
// numeric team id is the SAME numbering as lib/espn/proTeams.ts's
// proTeamId (spot-checked 5 real teams against that existing map, all
// matched) — no separate team-id mapping needed.
const DEPTH_CHART_URL = (espnTeamId: number) => `https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/${espnTeamId}/depthcharts`;

interface EspnDepthChartAthlete {
  id?: string;
  displayName?: string;
}

interface EspnDepthChartResponse {
  depthchart?: Array<{
    name?: string; // "Base 4-3 D" | "Special Teams" | "3WR 1TE" (offense) — confirmed real group names, not exhaustive
    positions?: Record<string, { athletes?: EspnDepthChartAthlete[] }>;
  }>;
}

export type DepthChartPosition = "QB" | "RB" | "TE";

// Only QB/RB/TE — each is a single, clean depth-ordered list. WR is
// deliberately excluded: ESPN's own depth chart splits WR into three
// separate slot groups (wr1/wr2/wr3, reflecting route/formation roles more
// than a strict "next man up" pecking order), which doesn't map cleanly
// onto a single ordered list the way RB/QB/TE do — and "handcuff" as a
// real fantasy concept is overwhelmingly a running-back thing anyway (see
// lib/autopilot/waiverDecisions.ts's use of this).
const POSITION_KEY_MAP: Record<string, DepthChartPosition> = { qb: "QB", rb: "RB", te: "TE" };

export interface DepthChartEntry {
  position: DepthChartPosition;
  depthRank: number; // 1-indexed, 1 = starter
  espnPlayerId: number;
  name: string;
}

export async function getTeamDepthChart(espnTeamId: number): Promise<DepthChartEntry[]> {
  const res = await fetch(DEPTH_CHART_URL(espnTeamId), { cache: "no-store" });
  if (!res.ok) throw new Error(`ESPN depth chart fetch failed for team ${espnTeamId}: ${res.status}`);
  const data = (await res.json()) as EspnDepthChartResponse;

  const entries: DepthChartEntry[] = [];
  for (const group of data.depthchart ?? []) {
    for (const [posKey, posData] of Object.entries(group.positions ?? {})) {
      const position = POSITION_KEY_MAP[posKey];
      if (!position) continue;
      (posData.athletes ?? []).forEach((athlete, index) => {
        if (!athlete.id || !athlete.displayName) return;
        // Real captures show the same player appearing in more than one
        // named group in some cases (e.g. a formation-specific package) —
        // keep the first (best) depth rank seen per position, not every
        // duplicate.
        const espnPlayerId = Number(athlete.id);
        if (entries.some((e) => e.position === position && e.espnPlayerId === espnPlayerId)) return;
        entries.push({ position, depthRank: index + 1, espnPlayerId, name: athlete.displayName as string });
      });
    }
  }
  return entries;
}

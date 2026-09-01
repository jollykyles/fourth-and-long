import "server-only";
import { fetchGamePlayerStats, type PlayerGameStatLine } from "@/lib/signals/preseasonStats";

// Same host/auth pattern as preseasonStats.ts's own sportradarGet, kept
// local rather than importing that file's private helper — this hits a
// different, single-week schedule shape (that file's own fetch walks
// preseason weeks 0..maxWeek, a different concern from "give me this one
// real week's games").
const BASE_URL = "https://api.sportradar.com/nfl/official";

interface ScheduleGame {
  id: string;
  status: string;
}
interface ScheduleResponse {
  week: { games: ScheduleGame[] };
}

type SeasonType = "PRE" | "REG" | "PST";

/**
 * Real per-player target/red-zone-touch counts for every completed game in
 * one specific week — confirmed live against Sportradar's games/{id}/
 * statistics.json (the schedule/statistics endpoint family, NOT the
 * separate injuries product whose trial key has no live-season access —
 * see lib/signals/refresh.ts's own history for that distinction). A week
 * with no games finished yet (too early) returns an empty array, not an
 * error.
 */
export async function fetchWeeklyUsageStats(params: {
  apiKey: string;
  accessLevel: "trial" | "production";
  seasonYear: number;
  seasonType: SeasonType;
  week: number;
}): Promise<PlayerGameStatLine[]> {
  const res = await fetch(
    `${BASE_URL}/${params.accessLevel}/v7/en/games/${params.seasonYear}/${params.seasonType}/${params.week}/schedule.json`,
    { headers: { "x-api-key": params.apiKey } }
  );
  if (!res.ok) throw new Error(`Sportradar weekly schedule failed: ${res.status} ${res.statusText}`);
  const data = (await res.json()) as ScheduleResponse;
  const completedGameIds = (data.week?.games ?? []).filter((g) => g.status === "closed").map((g) => g.id);

  const perGame = await Promise.all(
    completedGameIds.map((gameId) => fetchGamePlayerStats({ apiKey: params.apiKey, accessLevel: params.accessLevel, gameId }))
  );
  return perGame.flat();
}

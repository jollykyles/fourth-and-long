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

  // Sequential, not Promise.all — same real gap preseasonStats.ts's
  // refreshPreseasonStats already found and fixed (see that function's own
  // comment): firing a whole week's worth of game-stats requests in
  // parallel trips the trial key's rate limit, a real confirmed 429, not a
  // fluke. This call site makes the identical request shape against the
  // same trial-tier key (SPORTRADAR_ACCESS_LEVEL=trial in production) but
  // never got the same fix — and since the caller (lib/signals/refresh.ts)
  // catches a failure here and degrades to an empty array, a rate-limit
  // hit was silently losing real target/red-zone-touch data with no
  // visible error anywhere, not failing loudly.
  const perGameLines: PlayerGameStatLine[][] = [];
  for (const gameId of completedGameIds) {
    perGameLines.push(await fetchGamePlayerStats({ apiKey: params.apiKey, accessLevel: params.accessLevel, gameId }));
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return perGameLines.flat();
}

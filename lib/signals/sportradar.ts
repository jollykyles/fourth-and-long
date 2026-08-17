// Confirmed against a real trial-key call (2025 REG week 10) — see project notes.
// Response shape, per team, per player:
//   injuries: [{ status, status_date, practice: { status }, primary, secondary? }]
// A single call reflects whatever is CURRENT as of when it's queried — Sportradar
// doesn't hand back a Wed/Thu/Fri history in one shot. The day-by-day picture is
// built by us: the cron calls this on a schedule and writes into the day-column
// (practice_wed/thu/fri) that matches when the call was made.

const BASE_URL = "https://api.sportradar.com/nfl/official";

interface SportradarInjury {
  status?: string; // "Out" | "Doubtful" | "Questionable" | ...
  status_date: string;
  practice?: { status?: string };
  primary?: string;
  secondary?: string;
}

interface SportradarPlayer {
  id: string;
  name: string;
  jersey: string;
  position: string;
  sr_id: string;
  injuries: SportradarInjury[];
}

interface SportradarTeam {
  id: string;
  name: string;
  market: string;
  alias: string; // e.g. "JAX"
  players: SportradarPlayer[];
}

interface SportradarWeeklyInjuriesResponse {
  season: { year: number; type: string };
  week: { sequence: number };
  teams: SportradarTeam[];
}

export type PracticeStatus = "full" | "limited" | "dnp" | null;
export type GameStatus = "questionable" | "doubtful" | "out" | null;

export interface RawInjurySignal {
  srPlayerId: string;
  fullName: string;
  team: string; // team alias, e.g. "JAX" — matches Sleeper's `team` field
  position: string;
  practiceStatus: PracticeStatus;
  gameStatus: GameStatus;
  primaryInjury: string | null;
}

function normalizePractice(raw: string | undefined): PracticeStatus {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (s.includes("full")) return "full";
  if (s.includes("limited")) return "limited";
  if (s.includes("did not")) return "dnp";
  return null;
}

function normalizeGameStatus(raw: string | undefined): GameStatus {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (s === "out") return "out";
  if (s === "doubtful") return "doubtful";
  if (s === "questionable") return "questionable";
  return null; // IR, PUP, suspended, etc. — not a start/sit-relevant designation
}

type SeasonType = "PRE" | "REG" | "PST";

/**
 * Fetches the current injury/practice snapshot for one NFL week.
 * `accessLevel` is "trial" during evaluation, "production" once licensed —
 * see project notes on Sportradar's trial terms before using this outside
 * of internal evaluation.
 */
export async function fetchWeeklyInjuries(params: {
  apiKey: string;
  accessLevel: "trial" | "production";
  seasonYear: number;
  seasonType: SeasonType;
  week: number; // 1-18
}): Promise<RawInjurySignal[]> {
  const week = String(params.week).padStart(2, "0");
  const url = `${BASE_URL}/${params.accessLevel}/v7/en/seasons/${params.seasonYear}/${params.seasonType}/${week}/injuries.json`;

  const res = await fetch(url, {
    headers: { "x-api-key": params.apiKey },
  });
  if (!res.ok) {
    throw new Error(`Sportradar weekly injuries failed: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as SportradarWeeklyInjuriesResponse;
  const signals: RawInjurySignal[] = [];

  for (const team of data.teams) {
    for (const player of team.players) {
      // A player can have more than one tracked injury; take the one with
      // the most recent status_date as the one that drives start/sit calls.
      const latest = [...player.injuries].sort((a, b) =>
        b.status_date.localeCompare(a.status_date)
      )[0];
      if (!latest) continue;

      signals.push({
        srPlayerId: player.sr_id,
        fullName: player.name,
        team: team.alias,
        position: player.position,
        practiceStatus: normalizePractice(latest.practice?.status),
        gameStatus: normalizeGameStatus(latest.status),
        primaryInjury: latest.primary ?? null,
      });
    }
  }

  return signals;
}

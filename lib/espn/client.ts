// ESPN has no official fantasy API. This targets the same reverse-engineered
// endpoint the community's espn-api project relies on — unofficial, could
// change without notice. Verified against a real league's live 2025-season
// response (see project notes): host, cookie handling, and the roster field
// paths below are all confirmed against actual data, not just assumed.
//
// Two things that differed from the commonly-referenced docs:
//  1. The real API host is lm-api-reads.fantasy.espn.com, NOT fantasy.espn.com
//     — the latter just 302s to the general site for any API-shaped request.
//  2. Team display name is a single `name` field, not split `location`/`nickname`
//     (that split is from an older API version).

import { espnProTeamIdToSleeperAbbr } from "@/lib/espn/proTeams";

const BASE_URL = "https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl";

export interface EspnAuth {
  espnS2: string;
  swid: string;
}

// ESPN's fixed defaultPositionId values. Corrected against real roster data —
// the first pass here had QB/WR/TE/K wrong (only RB and D/ST happened to be
// right) until verified against an actual team (Ja'Marr Chase, Hunter Henry,
// Jordan Love, Jason Myers all confirmed their real positions against this).
const POSITION_MAP: Record<number, string> = {
  1: "QB",
  2: "RB",
  3: "WR",
  4: "TE",
  5: "K",
  16: "D/ST",
};

interface EspnPlayer {
  fullName: string;
  defaultPositionId: number;
  proTeamId: number;
  injuryStatus?: string; // "ACTIVE" | "QUESTIONABLE" | "DOUBTFUL" | "OUT" | "INJURY_RESERVE"
}

interface EspnRosterEntry {
  playerPoolEntry: { player: EspnPlayer };
  lineupSlotId: number;
}

interface EspnTeam {
  id: number;
  name: string;
  roster?: { entries: EspnRosterEntry[] };
}

interface EspnLeagueResponse {
  settings?: { name?: string };
  teams: EspnTeam[];
}

async function espnGet<T>(
  leagueId: string,
  seasonYear: number,
  views: string[],
  auth: EspnAuth
): Promise<T> {
  const viewParams = views.map((v) => `view=${v}`).join("&");
  const url = `${BASE_URL}/seasons/${seasonYear}/segments/0/leagues/${leagueId}?${viewParams}`;

  // Confirmed by testing: ESPN expects the *raw* espn_s2 value (containing
  // literal / and + characters) in the Cookie header, not the percent-encoded
  // form some browsers show when you copy it from dev tools. Decoding here
  // means the connect flow can accept whatever the user pastes either way.
  const rawS2 = auth.espnS2.includes("%") ? decodeURIComponent(auth.espnS2) : auth.espnS2;

  const res = await fetch(url, {
    headers: {
      Cookie: `espn_s2=${rawS2}; SWID=${auth.swid}`,
    },
  });

  // ESPN returns a 302 to the generic fantasy homepage for bad auth/private
  // leagues rather than a clean 401 — `redirect: "manual"` isn't reliable
  // here across runtimes, so treat any non-JSON, non-ok response as an
  // auth failure rather than trying to parse it.
  if (!res.ok) {
    throw new Error(`ESPN league fetch failed: ${res.status}`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new Error(
      "ESPN didn't return league data — league ID may be wrong, or espn_s2/SWID may be expired."
    );
  }

  return res.json() as Promise<T>;
}

export interface EspnTeamOption {
  teamId: number;
  teamName: string;
  playerCount: number;
}

export async function getEspnLeagueTeams(
  leagueId: string,
  seasonYear: number,
  auth: EspnAuth
): Promise<{ leagueName: string; teams: EspnTeamOption[] }> {
  const data = await espnGet<EspnLeagueResponse>(
    leagueId,
    seasonYear,
    ["mTeam", "mSettings", "mRoster"],
    auth
  );

  return {
    leagueName: data.settings?.name ?? "Your ESPN League",
    teams: data.teams.map((t) => ({
      teamId: t.id,
      teamName: t.name,
      playerCount: t.roster?.entries?.length ?? 0,
    })),
  };
}

export interface EspnRosterPlayer {
  name: string;
  position: string;
  proTeamId: number;
  team: string | null;
  injuryStatus: string | null;
  isStarter: boolean;
}

// ESPN's lineup slot IDs: anything >= 20 is bench/IR, not a starting slot.
const BENCH_SLOT_IDS = new Set([20, 21]);

export async function getEspnTeamRoster(
  leagueId: string,
  seasonYear: number,
  teamId: number,
  auth: EspnAuth
): Promise<EspnRosterPlayer[]> {
  const data = await espnGet<EspnLeagueResponse>(leagueId, seasonYear, ["mRoster"], auth);
  const team = data.teams.find((t) => t.id === teamId);
  if (!team?.roster) return [];

  return team.roster.entries.map((entry) => {
    const player = entry.playerPoolEntry.player;
    // Confirmed: healthy players carry injuryStatus "ACTIVE", not null —
    // treat that as "nothing to flag" same as Sleeper/Sportradar's null.
    const status = player.injuryStatus;
    return {
      name: player.fullName,
      position: POSITION_MAP[player.defaultPositionId] ?? `POS_${player.defaultPositionId}`,
      proTeamId: player.proTeamId,
      team: espnProTeamIdToSleeperAbbr(player.proTeamId),
      injuryStatus: status && status !== "ACTIVE" ? status : null,
      isStarter: !BENCH_SLOT_IDS.has(entry.lineupSlotId),
    };
  });
}

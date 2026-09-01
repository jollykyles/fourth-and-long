// ESPN's proTeamId -> abbreviation mapping, confirmed against the real,
// unauthenticated `?view=proTeamSchedules` endpoint (no league/auth needed
// — this is public reference data). Every abbreviation matches Sleeper's
// convention except Washington: ESPN uses "WSH", Sleeper uses "WAS".
const ESPN_PRO_TEAM_ID_TO_ABBR: Record<number, string> = {
  0: "FA",
  1: "ATL",
  2: "BUF",
  3: "CHI",
  4: "CIN",
  5: "CLE",
  6: "DAL",
  7: "DEN",
  8: "DET",
  9: "GB",
  10: "TEN",
  11: "IND",
  12: "KC",
  13: "LV",
  14: "LAR",
  15: "MIA",
  16: "MIN",
  17: "NE",
  18: "NO",
  19: "NYG",
  20: "NYJ",
  21: "PHI",
  22: "ARI",
  23: "PIT",
  24: "LAC",
  25: "SF",
  26: "SEA",
  27: "TB",
  28: "WSH",
  29: "CAR",
  30: "JAX",
  33: "BAL",
  34: "HOU",
};

const ESPN_TO_SLEEPER_ABBR: Record<string, string> = { WSH: "WAS" };

/** Resolves an ESPN proTeamId to a team abbreviation in Sleeper's convention. */
export function espnProTeamIdToSleeperAbbr(proTeamId: number): string | null {
  const abbr = ESPN_PRO_TEAM_ID_TO_ABBR[proTeamId];
  if (!abbr || abbr === "FA") return null;
  return ESPN_TO_SLEEPER_ABBR[abbr] ?? abbr;
}

/** Every real NFL team's ESPN proTeamId (excludes the 0/"FA" sentinel). */
export function allEspnProTeamIds(): number[] {
  return Object.keys(ESPN_PRO_TEAM_ID_TO_ABBR)
    .map(Number)
    .filter((id) => id !== 0);
}

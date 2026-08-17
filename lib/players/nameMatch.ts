// Shared by every "match a third-party player list to our sleeper_player_id
// space" job (Sportradar signals, ESPN rosters, ...). Heuristic, not a
// guarantee — suffixes ("Jr.", "II") and stale team data after a trade are
// the known failure modes.
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip accents
    .replace(/[^a-z\s]/g, "") // strip punctuation (periods, apostrophes, suffixes like "Jr.")
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Sportradar and Sleeper agree on every team alias except the Rams —
// Sportradar uses "LA", Sleeper uses "LAR" — confirmed against a real
// week's full alias list from both sources. Shared by every Sportradar-
// sourced matcher (injury signals, preseason stats).
const SPORTRADAR_TO_SLEEPER_ABBR: Record<string, string> = { LA: "LAR" };

export function normalizeSportradarTeam(alias: string): string {
  return SPORTRADAR_TO_SLEEPER_ABBR[alias] ?? alias;
}

export type NameTeamIndex = Map<string, string>;

/** Builds a "normalized name|team -> sleeper_player_id" lookup once per batch. */
export function buildNameTeamIndex(
  players: Record<string, { full_name: string | null; team: string | null }>
): NameTeamIndex {
  const index: NameTeamIndex = new Map();
  for (const [playerId, p] of Object.entries(players)) {
    if (!p.full_name || !p.team) continue;
    index.set(`${normalizeName(p.full_name)}|${p.team}`, playerId);
  }
  return index;
}

export function lookupByNameTeam(index: NameTeamIndex, name: string, team: string): string | null {
  return index.get(`${normalizeName(name)}|${team}`) ?? null;
}

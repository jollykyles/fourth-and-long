import type { RawInjurySignal } from "@/lib/signals/sportradar";

// Sportradar and Sleeper don't share a player ID space, so signals coming from
// Sportradar have to be matched to Sleeper's `sleeper_player_id` by name + team.
// This is a heuristic, not a guarantee — suffixes ("Jr.", "II") and stale team
// data after a trade are the known failure modes. Unmatched signals are
// reported, not silently dropped, so match quality can be tuned from real data
// during the beta step in the plan rather than guessed at now.

// Sportradar and Sleeper agree on every team alias except the Rams — Sportradar
// uses "LA", Sleeper uses "LAR" — confirmed against a real week's full alias
// list from both sources.
const TEAM_ALIAS_TO_SLEEPER: Record<string, string> = { LA: "LAR" };

function normalizeTeam(alias: string): string {
  return TEAM_ALIAS_TO_SLEEPER[alias] ?? alias;
}

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip accents
    .replace(/[^a-z\s]/g, "") // strip punctuation (periods, apostrophes, suffixes like "Jr.")
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface MatchResult {
  signal: RawInjurySignal;
  sleeperPlayerId: string | null;
}

// Only full_name/team are actually read here, so callers can pass either the
// live Sleeper dictionary (SleeperPlayer) or our cached `players` table rows
// — the signals refresh route uses the latter, to avoid hitting Sleeper's
// full player dictionary on every cron run (see lib/sleeper/client.ts).
export function matchSignalsToSleeperIds(
  signals: RawInjurySignal[],
  sleeperPlayers: Record<string, { full_name: string | null; team: string | null }>
): MatchResult[] {
  // Build a lookup index once: normalized "name|team" -> sleeper_player_id
  const index = new Map<string, string>();
  for (const [playerId, p] of Object.entries(sleeperPlayers)) {
    if (!p.full_name || !p.team) continue;
    index.set(`${normalizeName(p.full_name)}|${p.team}`, playerId);
  }

  return signals.map((signal) => {
    const key = `${normalizeName(signal.fullName)}|${normalizeTeam(signal.team)}`;
    return { signal, sleeperPlayerId: index.get(key) ?? null };
  });
}

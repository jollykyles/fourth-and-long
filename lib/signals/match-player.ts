import type { SleeperPlayer } from "@/lib/sleeper/client";
import type { RawInjurySignal } from "@/lib/signals/sportradar";

// Sportradar and Sleeper don't share a player ID space, so signals coming from
// Sportradar have to be matched to Sleeper's `sleeper_player_id` by name + team.
// This is a heuristic, not a guarantee — suffixes ("Jr.", "II") and stale team
// data after a trade are the known failure modes. Unmatched signals are
// reported, not silently dropped, so match quality can be tuned from real data
// during the beta step in the plan rather than guessed at now.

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

export function matchSignalsToSleeperIds(
  signals: RawInjurySignal[],
  sleeperPlayers: Record<string, SleeperPlayer>
): MatchResult[] {
  // Build a lookup index once: normalized "name|team" -> sleeper_player_id
  const index = new Map<string, string>();
  for (const [playerId, p] of Object.entries(sleeperPlayers)) {
    if (!p.full_name || !p.team) continue;
    index.set(`${normalizeName(p.full_name)}|${p.team}`, playerId);
  }

  return signals.map((signal) => {
    const key = `${normalizeName(signal.fullName)}|${signal.team}`;
    return { signal, sleeperPlayerId: index.get(key) ?? null };
  });
}

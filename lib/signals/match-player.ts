import type { RawInjurySignal } from "@/lib/signals/sportradar";
import { buildNameTeamIndex, lookupByNameTeam } from "@/lib/players/nameMatch";

// Sportradar and Sleeper don't share a player ID space, so signals coming from
// Sportradar have to be matched to Sleeper's `sleeper_player_id` by name + team.
// This is a heuristic, not a guarantee — see lib/players/nameMatch.ts for the
// known failure modes. Unmatched signals are reported, not silently dropped,
// so match quality can be tuned from real data during the beta step in the
// plan rather than guessed at now.

// Sportradar and Sleeper agree on every team alias except the Rams — Sportradar
// uses "LA", Sleeper uses "LAR" — confirmed against a real week's full alias
// list from both sources.
const TEAM_ALIAS_TO_SLEEPER: Record<string, string> = { LA: "LAR" };

function normalizeTeam(alias: string): string {
  return TEAM_ALIAS_TO_SLEEPER[alias] ?? alias;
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
  const index = buildNameTeamIndex(sleeperPlayers);
  return signals.map((signal) => ({
    signal,
    sleeperPlayerId: lookupByNameTeam(index, signal.fullName, normalizeTeam(signal.team)),
  }));
}

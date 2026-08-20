import { storage } from "#imports";

// Keyed "leagueId:teamId" — persisted (not sessionStorage) so declining the
// proactive Auto-Pilot prompt for a team sticks across browser restarts
// instead of asking again every time that team's roster page loads.
export const dismissedAutopilotPrompts = storage.defineItem<string[]>("local:autopilotPromptDismissed", {
  fallback: [],
});

export function promptKey(leagueId: string, teamId: number): string {
  return `${leagueId}:${teamId}`;
}

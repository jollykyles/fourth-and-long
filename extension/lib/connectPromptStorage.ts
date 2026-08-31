import { storage } from "#imports";

// Same shape/reasoning as autopilotPromptStorage.ts's identical pattern,
// kept as its own separate storage item rather than sharing one — dismissing
// "connect this team?" and dismissing "turn on Auto-Pilot?" are two
// different decisions about two different prompts, and conflating their
// dismissal state would mean declining one silently also declines the
// other.
export const dismissedConnectPrompts = storage.defineItem<string[]>("local:connectPromptDismissed", {
  fallback: [],
});

export function connectPromptKey(leagueId: string, teamId: number): string {
  return `${leagueId}:${teamId}`;
}

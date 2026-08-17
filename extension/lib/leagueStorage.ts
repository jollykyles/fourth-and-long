import { storage } from "#imports";

export interface ConnectedSleeperLeague {
  leagueId: string;
  rosterId: number;
  leagueName: string;
  season: string;
}

// Configured once from the popup (paste league ID, pick your roster — same
// flow the web app already has, reused here since Sleeper's public API
// needs no auth either way). The Sleeper content script reads this to know
// which roster to fetch on sleeper.com.
export const sleeperLeagueStorage = storage.defineItem<ConnectedSleeperLeague | null>(
  "local:sleeperLeague",
  { fallback: null }
);

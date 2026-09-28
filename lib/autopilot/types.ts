// Shared between decideAutopilotForLeague.ts, executeAutopilotForLeague.ts,
// and every route that loads a `leagues` row to hand to either of them —
// kept in its own file (rather than living on one of those two, the way it
// used to live on runAutopilotForLeague.ts alone) so neither has to import
// from the other just for this type.
export interface AutopilotLeagueRow {
  id: string;
  user_id: string;
  espn_league_id: string;
  espn_team_id: number;
  season: string;
  espn_s2_encrypted: string;
  espn_swid_encrypted: string;
  settings_synced_at: string | null;
  team_name: string | null;
  faab_bid_aggressiveness: string | null;
}

export interface AutopilotRunResult {
  leagueId: string;
  status: string;
  detail?: string;
  // Only set by decideAutopilotForLeague — the exact autopilot_pending_decisions
  // row ids it just inserted (empty array if it queued nothing). See
  // executeAutopilotForLeague.ts's onlyPendingIds option: an immediate-
  // execute caller passes this straight through, so it only ever acts on
  // the decisions THIS pass just made — never on some other, older, still
  // mid-review-window pending row for the same league.
  decidedPendingIds?: string[];
}

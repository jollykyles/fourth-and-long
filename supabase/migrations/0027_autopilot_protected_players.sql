-- A standing, per-league "never let Auto-Pilot touch this player" list —
-- distinct from a one-time per-run cancel (see autopilot_pending_decisions
-- in 0028), which only skips a specific already-decided move for today.
-- computeTeamDecisions.ts fetches this set and threads it into both
-- computeLineupDecisions and computeWaiverDecisions so a protected player
-- is never proposed as a swap/fill/IR/drop candidate in the first place.
create table autopilot_protected_players (
  league_id uuid not null references leagues(id) on delete cascade,
  sleeper_player_id text not null,
  created_at timestamptz not null default now(),
  primary key (league_id, sleeper_player_id)
);

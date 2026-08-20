-- Append-only snapshot of every draft board run, one row per ranked
-- candidate per run. draft_board_entries only ever holds the CURRENT
-- rank (each regen overwrites it), so there was no way to answer "is this
-- player trending up or down" in general — only per-user, and only for
-- players already assigned to a plan slot (draft_plan_slots.baseline_rank).
-- This is the same idea applied league-wide: real day-over-day rank
-- movement as /api/draft-board/generate keeps running on its normal cron
-- cadence, not a synthetic or user-scoped signal.
create table draft_board_rank_history (
  id uuid primary key default gen_random_uuid(),
  season text not null,
  sleeper_player_id text not null references players(sleeper_player_id),
  position text not null,
  rank int not null,
  score numeric not null,
  recorded_at timestamptz not null default now()
);
create index on draft_board_rank_history (season, sleeper_player_id, recorded_at desc);

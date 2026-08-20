-- Append-only log of real, observed changes to a player's signal fields —
-- player_weekly_signals only ever holds the CURRENT value per
-- (player, season, season_type, week), overwritten on every refresh run, so
-- there was no way to answer "what changed and when" for a specific
-- player's own history. Mirrors draft_board_rank_history's append-only
-- pattern, applied per-metric instead of per-rank-snapshot.
--
-- Only real transitions get a row (see lib/signals/refresh.ts's diffing) —
-- never a fabricated narrative, same discipline as the rest of this
-- project's signals code. previous_value is null only for a metric's
-- first-ever observation for that player (nothing to have changed from yet).
create table player_signal_events (
  id uuid primary key default gen_random_uuid(),
  sleeper_player_id text not null references players(sleeper_player_id),
  season text not null,
  season_type text not null,
  week int not null,
  metric text not null check (metric in ('practice_wed', 'practice_thu', 'practice_fri', 'game_status', 'snap_pct', 'close_call')),
  previous_value text,
  new_value text not null,
  recorded_at timestamptz not null default now()
);
create index on player_signal_events (sleeper_player_id, recorded_at desc);
create index on player_signal_events (season, season_type, week, recorded_at desc);

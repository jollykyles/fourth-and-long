-- Real target/red-zone-usage per player per week, from Sportradar's
-- already-working games/{id}/statistics.json (confirmed live: the same
-- endpoint family preseasonStats.ts already uses successfully — unlike
-- the injuries endpoint, this trial key has real access to it). Raw
-- current-week counts only, no separate trailing-average column: unlike
-- snap_pct's noisier game-to-game variance (which is why that one uses a
-- 3-game smoothed average), a single week's target/red-zone jump is
-- already a meaningful, fast-moving role signal on its own — smoothing it
-- would delay catching exactly the kind of breakout this exists to catch.
-- Week-over-week comparison is done at read time against the prior week's
-- row, which this table's own weekly history already provides for free.
alter table player_weekly_signals
  add column targets integer,
  add column redzone_touches integer;

-- Constraint name looked up rather than hardcoded — same discipline as
-- 0022_espn_injury_signal.sql's identical situation.
do $$
declare
  metric_constraint text;
begin
  select conname into metric_constraint
    from pg_constraint
    where conrelid = 'player_signal_events'::regclass and contype = 'c';
  execute format('alter table player_signal_events drop constraint %I', metric_constraint);
end $$;

alter table player_signal_events add constraint player_signal_events_metric_check
  check (metric in ('game_status', 'injury_note', 'snap_pct', 'targets', 'redzone_touches', 'close_call'));

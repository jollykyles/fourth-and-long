-- Replaces Sportradar with ESPN's public injuries API as the practice/
-- injury signal source (lib/espn/injuries.ts) — live-testing found the
-- Sportradar trial key had no access to the live 2026 season at all (only
-- a frozen 2025 demo season), so player_weekly_signals had never actually
-- been written to for the real current season. ESPN's endpoint has no
-- day-by-day Wed/Thu/Fri structured practice field, so those columns are
-- now dead; in exchange it gives real beat-reporter commentary per injury
-- report, stored here for Claude to read the same way recentNews already
-- works.
alter table player_weekly_signals
  drop column practice_wed,
  drop column practice_thu,
  drop column practice_fri,
  add column injury_note text;

-- Constraint name looked up rather than hardcoded — same discipline as
-- 0005_season_type.sql's identical situation.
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
  check (metric in ('game_status', 'injury_note', 'snap_pct', 'close_call'));

-- player_weekly_signals/recommendations were keyed by (player, season, week)
-- with no notion of PRE/REG/PST — meaning a preseason "week 2" and a
-- regular-season "week 2" (unrelated weeks that just happen to share a
-- number) would silently collide and overwrite each other. Not a problem
-- while only regular-season data existed, but real now that the extension
-- needs to show something meaningful during preseason too.
--
-- Constraint names are looked up rather than hardcoded (Postgres's
-- auto-generated name for an inline `unique (...)` is deterministic, but
-- looking it up avoids the migration silently failing if that ever isn't
-- the case).
do $$
declare
  signals_constraint text;
  recs_constraint text;
begin
  select conname into signals_constraint
    from pg_constraint
    where conrelid = 'player_weekly_signals'::regclass and contype = 'u';
  execute format('alter table player_weekly_signals drop constraint %I', signals_constraint);

  select conname into recs_constraint
    from pg_constraint
    where conrelid = 'recommendations'::regclass and contype = 'u';
  execute format('alter table recommendations drop constraint %I', recs_constraint);
end $$;

alter table player_weekly_signals add column season_type text not null default 'REG';
alter table player_weekly_signals add constraint player_weekly_signals_unique
  unique (sleeper_player_id, season, season_type, week);

alter table recommendations add column season_type text not null default 'REG';
alter table recommendations add constraint recommendations_unique
  unique (sleeper_player_id, season, season_type, week, signal_hash);

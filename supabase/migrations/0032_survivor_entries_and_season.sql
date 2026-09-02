-- Multi-entry support: the founder runs two parallel Survivor Pool entries
-- ("kyle-ortiz-1", "kyle-ortiz-2"), confirmed via their real pool's own
-- tracking spreadsheet — each entry has a fully independent pick history
-- and "already used" team list, since the pool's "one team per entry"
-- rule applies per entry, not per person. Free text, not an enum: the
-- founder's own spreadsheet shows entry names/counts vary year to year.
--
-- One real pick already exists (LAC, week 1) with no entry_label —
-- backfilled to 'kyle-ortiz-1' below since that's a reasonable default;
-- easy to fix via the new DELETE (undo) + repick if it's actually the
-- other entry's pick.
alter table survivor_picks add column entry_label text not null default 'kyle-ortiz-1';
alter table survivor_picks alter column entry_label drop default;

-- Real season-long schedule + strength projection, cached because the
-- underlying inputs (schedule, team stats) change slowly relative to the
-- current week's odds/injuries — refreshed on demand via its own button,
-- not the hourly cadence the current-week analysis might eventually want.
create table survivor_season_grid (
  id uuid primary key default gen_random_uuid(),
  season text not null,
  -- { [team]: { [week]: { opponent, isHome, winProbability, source } } }
  -- — see lib/survivor/computeSeasonGrid.ts.
  grid jsonb not null,
  strategy_narrative text not null,
  model text not null,
  generated_at timestamptz not null default now()
);
create unique index survivor_season_grid_season_unique on survivor_season_grid (season);

alter table survivor_season_grid enable row level security;

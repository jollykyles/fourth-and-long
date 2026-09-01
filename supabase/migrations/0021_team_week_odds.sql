-- Game-script signals (point spread, game total) from The Odds API
-- (the-odds-api.com), confirmed free "Starter" tier: 500 credits/month,
-- cost = markets requested x regions requested. Fetched a few times a day
-- on real NFL game days only (see .github/workflows/refresh-odds.yml) to
-- stay well under that cap — see lib/odds/refreshOdds.ts for the exact
-- budget math.
--
-- One row per team per week (not per game) so decision code can join
-- straight off players.nfl_team without knowing which team is home/away.
-- Both teams in a matchup get a row; each stores its OWN spread (negative
-- = favored) against the same shared total, so implied team total can be
-- derived at read time (total/2 - spread/2) rather than persisted twice.
create table team_week_odds (
  season text not null,
  season_type text not null,
  week integer not null,
  nfl_team text not null,
  opponent text not null,
  is_home boolean not null,
  spread numeric,
  total numeric,
  fetched_at timestamptz not null default now(),
  primary key (season, season_type, week, nfl_team)
);

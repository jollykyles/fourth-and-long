-- Real per-game weather, tied to the home team's stadium (ESPN's own
-- venue.indoor field, confirmed live to correctly treat retractable-roof
-- stadiums like AT&T Stadium as indoor — closed for the vast majority of
-- real NFL games) and Open-Meteo's genuinely free, no-API-key forecast
-- API. Replaces an earlier attempt to scrape AccuWeather data embedded in
-- ESPN's scoreboard page, which turned out not to be reliably capturable.
--
-- Static reference data, rarely changes (a stadium doesn't move mid-
-- season) — refreshed independently of the weather itself.
create table nfl_team_venues (
  nfl_team text primary key,
  indoor boolean not null,
  city text not null,
  state text,
  latitude numeric,
  longitude numeric,
  fetched_at timestamptz not null default now()
);

-- Same "one row per team per week" shape as team_week_odds — both teams
-- in a matchup get a row pointing at the same home stadium's forecast, so
-- decision code can join straight off players.nfl_team. is_dome true
-- means the other weather columns are deliberately null (nothing to
-- forecast, not a fetch failure).
create table game_weather (
  season text not null,
  season_type text not null,
  week integer not null,
  nfl_team text not null,
  opponent text not null,
  is_home boolean not null,
  kickoff_at timestamptz not null,
  is_dome boolean not null,
  temperature_f numeric,
  wind_mph numeric,
  precipitation_chance numeric,
  fetched_at timestamptz not null default now(),
  primary key (season, season_type, week, nfl_team)
);

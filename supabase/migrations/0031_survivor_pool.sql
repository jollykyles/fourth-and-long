-- NFL Survivor Pool Advisor — a private, approval-gated tool for the
-- founder's own real-money pool, fully independent of the paid Auto-Pilot
-- product. Reuses profiles/auth entirely; access itself is gated by two
-- new profiles columns rather than a separate user system.
alter table profiles add column survivor_access_approved boolean not null default false;
alter table profiles add column survivor_access_requested_at timestamptz;

-- Real market moneyline (h2h) odds, added alongside the existing
-- spread/total columns rather than a new table — same one-row-per-team-
-- per-week shape. Nullable: only ever populated by the survivor feature's
-- own on-demand refresh (lib/odds/refreshOdds.ts's new includeMoneyline
-- option), never by the existing hourly fantasy cron (adding h2h to that
-- cadence would push past The Odds API's free 500-credit/month tier — see
-- lib/odds/theOddsApi.ts's own comment). Decimal odds (e.g. 1.56), not
-- American — this team's own side of the moneyline market.
alter table team_week_odds add column moneyline numeric;

-- One row per game per week, not per team — the analysis itself compares
-- both teams together, so there is exactly one real verdict per game.
-- Keyed by the home team (team_week_odds' own PK shape uses nfl_team, but
-- a game is uniquely identified by (season, season_type, week, home_team)
-- since a team plays at most one game per week).
create table survivor_game_analysis (
  id uuid primary key default gen_random_uuid(),
  season text not null,
  season_type text not null,
  week int not null,
  home_team text not null,
  away_team text not null,
  -- { pickedTeam, confidence: "very high"|"high"|"medium"|"low", reasoning,
  --   citedSignals: string[] } — see lib/claude/survivorPrompts.ts.
  verdict jsonb not null,
  model text not null,
  generated_at timestamptz not null default now()
);
create unique index survivor_game_analysis_unique on survivor_game_analysis (season, season_type, week, home_team);

-- The founder's real pick history — result is set manually after each
-- week's games finish (no live score-polling in v1, a deliberate scope
-- cut). Used to compute which teams are no longer pickable.
create table survivor_picks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  season text not null,
  week int not null,
  team text not null,
  result text not null default 'pending' check (result in ('pending', 'win', 'loss', 'tie')),
  created_at timestamptz not null default now()
);
create index on survivor_picks (user_id, season);

-- Confirmed via this session's own RLS audit (0029_enable_missing_rls.sql):
-- every real access path to both new tables goes exclusively through the
-- server-side admin client (never a browser Supabase client), so enabling
-- RLS with zero policies is the correct, deliberate choice here — not an
-- oversight to fill in later.
alter table survivor_game_analysis enable row level security;
alter table survivor_picks enable row level security;

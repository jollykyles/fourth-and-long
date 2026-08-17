-- Real preseason box-score production (receiving/rushing/passing), aggregated
-- across every completed preseason game so far this season. A separate
-- concept from player_weekly_signals (practice reports / game status) —
-- this is about draft-value production, not weekly start/sit ambiguity, and
-- it's the only real signal available before a regular season exists to
-- generate weekly signals for at all.
create table player_preseason_stats (
  id uuid primary key default gen_random_uuid(),
  sleeper_player_id text not null references players(sleeper_player_id),
  season text not null,
  games_played int not null default 0,
  targets int not null default 0,
  receptions int not null default 0,
  receiving_yards int not null default 0,
  receiving_tds int not null default 0,
  rush_attempts int not null default 0,
  rushing_yards int not null default 0,
  rushing_tds int not null default 0,
  pass_attempts int not null default 0,
  pass_completions int not null default 0,
  passing_yards int not null default 0,
  passing_tds int not null default 0,
  interceptions int not null default 0,
  stats_hash text not null,
  updated_at timestamptz not null default now(),
  unique (sleeper_player_id, season)
);

-- AI-reasoned draft board entries; global cache like recommendations,
-- regenerated only when stats_hash changes (same cache-then-generate
-- pattern, see lib/claude/generate.ts).
create table draft_board_entries (
  id uuid primary key default gen_random_uuid(),
  sleeper_player_id text not null references players(sleeper_player_id),
  season text not null,
  position text not null,
  rank int not null,
  score numeric not null,
  reasoning_markdown text,
  model text,
  prompt_tokens int,
  completion_tokens int,
  stats_hash text not null,
  generated_at timestamptz not null default now(),
  unique (sleeper_player_id, season)
);
create index on draft_board_entries (season, position, rank);

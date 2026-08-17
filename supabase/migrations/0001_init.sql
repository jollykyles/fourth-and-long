-- Initial schema, per the approved MVP plan.
-- players / player_weekly_signals / recommendations are global caches keyed
-- by player+week, not per-user — this is what makes LLM cost scale with
-- "ambiguous players in the NFL that week" instead of subscriber count.

create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  sleeper_username text,
  created_at timestamptz not null default now()
);

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  ls_subscription_id text unique not null,
  ls_customer_id text not null,
  status text not null, -- active | past_due | cancelled | expired | on_trial
  plan_variant_id text not null,
  renews_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on subscriptions (user_id);

create table sleeper_leagues (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  sleeper_league_id text not null,
  sleeper_user_id text not null,
  sleeper_roster_id int not null,
  league_name text not null,
  season text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (user_id, sleeper_league_id, season)
);

-- Global cache of Sleeper's /players/nfl dictionary, refreshed at most once daily.
create table players (
  sleeper_player_id text primary key,
  full_name text not null,
  position text,
  nfl_team text,
  injury_status text,
  fantasy_positions text[],
  updated_at timestamptz not null default now()
);

-- One row per player per week: practice reports, snap trend.
create table player_weekly_signals (
  id uuid primary key default gen_random_uuid(),
  sleeper_player_id text not null references players(sleeper_player_id),
  season text not null,
  week int not null,
  practice_wed text, -- 'full' | 'limited' | 'dnp' | null
  practice_thu text,
  practice_fri text,
  game_status text, -- 'questionable' | 'doubtful' | 'out' | null
  snap_pct numeric,
  snap_pct_prev_avg numeric,
  source text not null, -- 'sportradar' | 'nflverse'
  signal_hash text not null,
  fetched_at timestamptz not null default now(),
  unique (sleeper_player_id, season, week)
);
create index on player_weekly_signals (season, week);

-- AI reasoning cache; only regenerated when signal_hash changes.
create table recommendations (
  id uuid primary key default gen_random_uuid(),
  sleeper_player_id text not null references players(sleeper_player_id),
  season text not null,
  week int not null,
  signal_hash text not null,
  is_close_call boolean not null,
  verdict text, -- 'start' | 'sit' | 'flex-toss-up'
  reasoning_markdown text,
  model text not null,
  prompt_tokens int,
  completion_tokens int,
  generated_at timestamptz not null default now(),
  unique (sleeper_player_id, season, week, signal_hash)
);
create index on recommendations (season, week);

-- Lemon Squeezy webhook idempotency log.
create table webhook_events (
  id text primary key, -- Lemon Squeezy event id
  event_type text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

alter table profiles enable row level security;
alter table subscriptions enable row level security;
alter table sleeper_leagues enable row level security;

create policy "own profile" on profiles for all using (auth.uid() = id);
create policy "own subscriptions" on subscriptions for all using (auth.uid() = user_id);
create policy "own leagues" on sleeper_leagues for all using (auth.uid() = user_id);

-- players / player_weekly_signals / recommendations / webhook_events are
-- intentionally left without RLS policies: they're only ever touched
-- server-side via the Supabase service-role client (see lib/supabase/admin.ts),
-- gated by subscription checks in API routes/middleware, never exposed
-- directly to the browser client.

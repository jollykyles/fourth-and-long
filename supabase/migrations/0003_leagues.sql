-- Generalizes sleeper_leagues into a platform-agnostic leagues table now
-- that ESPN is a real, first-class integration alongside Sleeper (the
-- original plan only scoped Sleeper; ESPN was added mid-build per user
-- request). ESPN's espn_s2/SWID are real session credentials, not a public
-- id like Sleeper's league id, so they're stored encrypted at rest — see
-- lib/crypto/secretBox.ts. The encryption key lives only in server env,
-- never in the database, so a DB-only compromise doesn't expose usable
-- credentials.
--
-- No data migration needed: sleeper_leagues was never written to by any
-- shipped code path (the connect flow used URL params / sessionStorage as
-- temporary state until this migration), so it's safe to drop outright.
drop table if exists sleeper_leagues;

create type league_platform as enum ('sleeper', 'espn');

create table leagues (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  platform league_platform not null,
  league_name text not null,
  season text not null,
  is_active boolean not null default true,

  sleeper_league_id text,
  sleeper_user_id text,
  sleeper_roster_id int,

  espn_league_id text,
  espn_team_id int,
  espn_s2_encrypted text,
  espn_swid_encrypted text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint leagues_platform_fields check (
    (platform = 'sleeper'
      and sleeper_league_id is not null
      and sleeper_user_id is not null
      and sleeper_roster_id is not null)
    or
    (platform = 'espn'
      and espn_league_id is not null
      and espn_team_id is not null
      and espn_s2_encrypted is not null
      and espn_swid_encrypted is not null)
  )
);

create unique index leagues_sleeper_unique on leagues (user_id, sleeper_league_id, season)
  where platform = 'sleeper';
create unique index leagues_espn_unique on leagues (user_id, espn_league_id, espn_team_id, season)
  where platform = 'espn';

alter table leagues enable row level security;
create policy "own leagues" on leagues for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

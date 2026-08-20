-- Persists a user's planned draft roster per ESPN team so the extension can
-- show it back to them (with trending insight) between now and their real
-- draft, not just a one-off ranked list. Slots are pre-seeded with a
-- standard shape (see app/api/extension/draft-plan/route.ts) rather than
-- matching each league's exact settings — a reasonable default now beats
-- blocking this on parsing ESPN's full roster-settings schema.
create table draft_plan_slots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  espn_league_id text not null,
  espn_team_id int not null,
  slot_label text not null,
  slot_order int not null,
  eligible_positions text[] not null,
  sleeper_player_id text references players(sleeper_player_id),
  baseline_rank int,
  assigned_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (user_id, espn_league_id, espn_team_id, slot_label)
);

alter table draft_plan_slots enable row level security;

create policy "own draft plan slots" on draft_plan_slots
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

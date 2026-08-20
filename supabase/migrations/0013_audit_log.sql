-- Records every roster-changing action this product takes on a real ESPN
-- team, whether a user clicked it (today, the only case that exists) or
-- Auto-Pilot executed it unattended (once that exists) — see the `actor`
-- check constraint below. Purpose is explicitly evidentiary: if a user
-- disputes a move ("I never did that" / "your AI messed up my team"),
-- this is the record that settles it, so it's designed to be hard to
-- dispute itself:
--   - Written only by server-side code with the service-role key (no
--     insert/update/delete policy granted to the authenticated role at
--     all, below) — a compromised or buggy client can log a false record
--     of failure, never silently erase or edit a real one.
--   - espn_league_id/espn_team_id are stored directly, not only via
--     league_id's foreign key, so the record stays fully self-describing
--     even after a league is disconnected/deleted — `on delete set null`
--     rather than cascade, since deleting a league must never delete its
--     history.
--   - request_payload/response_payload capture the actual transaction
--     body sent and what ESPN actually said back, not just a one-line
--     summary, so a dispute can be checked against the real exchange.
create table audit_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  actor text not null check (actor in ('user', 'autopilot')),
  league_id uuid references leagues(id) on delete set null,
  espn_league_id text not null,
  espn_team_id int not null,
  action text not null,
  request_payload jsonb not null,
  result_status text not null check (result_status in ('success', 'error')),
  response_payload jsonb,
  error_message text,
  created_at timestamptz not null default now()
);
create index on audit_log (user_id, created_at desc);

alter table audit_log enable row level security;
-- Read-only for the account it belongs to ("for security and history
-- purposes" includes the user being able to see their own record) — no
-- insert/update/delete policy exists for the authenticated role at all, so
-- only the service-role client (server-side only) can ever write a row.
create policy "users can view own audit log" on audit_log for select
  using (auth.uid() = user_id);

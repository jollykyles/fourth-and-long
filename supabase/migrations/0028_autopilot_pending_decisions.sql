-- Auto-Pilot's decide/hold/review/execute split (lib/autopilot/
-- decideAutopilotForLeague.ts writes these, executeAutopilotForLeague.ts
-- reads and resolves them). decision_payload carries the exact
-- LineupDecision/WaiverDecision object computed at decide time — execute
-- time replays it verbatim rather than recomputing, so what a user reviews
-- is always exactly what runs (or is skipped, if cancelled).
create table autopilot_pending_decisions (
  id uuid primary key default gen_random_uuid(),
  league_id uuid not null references leagues(id) on delete cascade,
  user_id uuid not null,
  kind text not null check (kind in ('lineup_swap', 'lineup_fill', 'lineup_ir', 'waiver_claim')),
  decision_payload jsonb not null,
  reason text not null,
  status text not null default 'pending' check (status in ('pending', 'cancelled', 'executed', 'failed')),
  created_at timestamptz not null default now(),
  execute_after timestamptz not null,
  executed_at timestamptz
);

create index autopilot_pending_decisions_league_status_idx on autopilot_pending_decisions (league_id, status);

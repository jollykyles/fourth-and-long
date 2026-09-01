-- Fixes a real Supabase-flagged critical vulnerability: these 16 tables
-- were created across this project's history with Row-Level Security
-- never enabled, meaning the public anon key (NEXT_PUBLIC_SUPABASE_ANON_KEY,
-- genuinely browser-exposed) could read/write/delete every row in them
-- directly via PostgREST, with zero auth check.
--
-- Confirmed via a full codebase audit before writing this: every single
-- reference to every one of these tables goes exclusively through
-- lib/supabase/admin.ts's createAdminClient() (the service-role key,
-- which bypasses RLS entirely) — never through the browser client or a
-- session-scoped server client. So a bare `enable row level security`
-- with NO policies is the correct fix, not a gap needing a policy: it
-- makes anon/authenticated get zero access (the same "zero access" they
-- effectively should have had all along), while every real code path in
-- this app keeps working identically, since service_role always bypasses
-- RLS regardless of what policies exist.
alter table players enable row level security;
alter table player_weekly_signals enable row level security;
alter table recommendations enable row level security;
alter table webhook_events enable row level security;
alter table player_preseason_stats enable row level security;
alter table draft_board_entries enable row level security;
alter table draft_board_rank_history enable row level security;
alter table player_signal_events enable row level security;
alter table app_settings enable row level security;
alter table team_week_odds enable row level security;
alter table team_depth_charts enable row level security;
alter table nfl_team_venues enable row level security;
alter table game_weather enable row level security;
alter table autopilot_protected_players enable row level security;
alter table autopilot_pending_decisions enable row level security;
alter table player_news_events enable row level security;

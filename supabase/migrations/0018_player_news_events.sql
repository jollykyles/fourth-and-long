-- Real ESPN news items (lib/espn/news.ts) that actually feed into
-- start/sit recommendations and Auto-Pilot's decisions, not just the
-- passive per-player "News" button. Append-only, matching three existing
-- precedents in this codebase (player_signal_events, draft_board_rank_history,
-- audit_log) — none of which have RLS, since they're global service-role-only
-- caches, not user data. Same here.
--
-- Keyed by espn_player_id, deliberately NOT sleeper_player_id (no FK to
-- players, whose primary key is a sleeper id) — the standing direction is
-- ESPN-only, and this table is new enough to not carry forward the legacy
-- sleeper-id-keyed signals pipeline's dependency. Where this table has to
-- connect to that still-sleeper-id-keyed pipeline (recommendations below),
-- that's a transient per-request lookup, not schema.
create table player_news_events (
  id uuid primary key default gen_random_uuid(),
  espn_player_id bigint not null,
  espn_news_id bigint not null,
  headline text not null,
  story text,
  published timestamptz not null,
  recorded_at timestamptz not null default now(),
  unique (espn_player_id, espn_news_id)
);
create index on player_news_events (espn_player_id, published desc);

-- A second, independent axis of "is this recommendation still current,"
-- alongside signal_hash (untouched — see lib/signals/hash.ts, kept that way
-- deliberately to avoid a sequencing dependency on when news gets fetched
-- relative to refreshWeeklySignals). Null for a recommendation generated
-- with no qualifying recent news at the time.
alter table recommendations add column news_fingerprint text;
alter table recommendations drop constraint recommendations_unique;
alter table recommendations add constraint recommendations_unique
  unique (sleeper_player_id, season, season_type, week, signal_hash, news_fingerprint);

-- "Good player, currently hurt, genuinely coming back — worth stashing
-- now while available" — a real, different question from everything the
-- waiver/lineup engines already answer (which only ever look at "can I
-- use this player THIS WEEK," and correctly refuse to suggest anyone on
-- IR for that). Requested directly, 2026-10-09, after confirming live
-- that the existing injury-exclusion fix (season-ending IR players no
-- longer suggested as active moves) was working correctly but left this
-- separate, real opportunity untouched.
--
-- Deliberately global (keyed by sleeper_player_id + season, not
-- per-league) — whether a player is worth stashing is a property of the
-- player, not of any one league; whether they're actually available to
-- stash in a given league is a separate, free-agent-pool question
-- resolved at read time by app/api/leagues/[id]/stash-candidates, not
-- stored here. One row per player per season, always overwritten with
-- the latest assessment (no history needed — only "is this still true
-- right now" matters for a feature about what to do today).
create table stash_candidates (
  sleeper_player_id text not null references players(sleeper_player_id),
  season text not null,
  -- False means: confirmed season-ending, or Claude judged the
  -- underlying reasoning doesn't actually support a real return-soon
  -- story — never shown as a stash suggestion either way.
  is_stash_worthy boolean not null,
  -- Short, honest, free-text estimate grounded in whatever the source
  -- reasoning actually said ("Expected back around Week 6") — null when
  -- is_stash_worthy is false, or when worthy but no real timeline could
  -- be read from the source text (never fabricated).
  return_estimate text,
  reasoning text not null,
  -- The draft-board rank this player had when assessed — carried through
  -- so a read doesn't need a second join just to show/sort by it, same
  -- reasoning lib/autopilot/waiverDecisions.ts's WaiverDecision carries
  -- addRank/dropRank directly.
  draft_board_rank integer,
  -- The recommendations row's own generated_at this assessment was based
  -- on — cache key: if a player's most recent recommendation hasn't
  -- changed since last assessed, there's nothing new to re-read and this
  -- run is a free cache hit, not a fresh Claude call.
  based_on_recommendation_at timestamptz not null,
  model text not null,
  generated_at timestamptz not null default now(),
  primary key (sleeper_player_id, season)
);

alter table stash_candidates enable row level security;
-- No policies — admin-client-only access, same established pattern as
-- every other server-computed cache table in this project (see
-- 0029_enable_missing_rls.sql's own precedent).

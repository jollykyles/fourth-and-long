-- User-set policy for how aggressively Auto-Pilot bids real FAAB budget on
-- autonomous waiver claims (see lib/autopilot/faabBid.ts) — only meaningful
-- when waiver_type = 'faab' (0014_league_settings.sql). Defaults to the
-- conservative end since this spends a real, finite per-team budget
-- without a human confirming each bid.
alter table leagues add column faab_bid_aggressiveness text not null default 'conservative'
  check (faab_bid_aggressiveness in ('conservative', 'aggressive'));

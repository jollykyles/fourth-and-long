-- Caches a snapshot of ESPN league rules that are already fetched on every
-- roster read (the mSettings view — see lib/espn/client.ts) but previously
-- discarded after computing isFaabLeague/lineupSlotCounts. Autopilot's
-- waiver-claim decision needs waiver_type up front (to know whether it's
-- allowed to auto-execute or must fall back to advisory-only, see
-- lib/espn/write.ts's FAAB gap), and the dashboard/extension can use the
-- rest to describe a league's real rules without a live ESPN round-trip.
-- Nullable/absent until the first sync — see lib/espn/syncLeagueSettings.ts.
alter table leagues add column waiver_type text check (waiver_type in ('faab', 'priority'));
alter table leagues add column acquisition_budget integer;
alter table leagues add column waiver_process_days jsonb;
alter table leagues add column waiver_process_hour integer;
-- Whether this league's lineupSlotCounts includes a nonzero count for
-- ESPN's fixed IR (slot 21) / FLEX RB-WR-TE (slot 23) — confirmed present
-- via a real captured mSettings response, but not every league uses them.
alter table leagues add column ir_slot_enabled boolean;
alter table leagues add column flex_slot_enabled boolean;
alter table leagues add column lineup_slot_counts jsonb;
alter table leagues add column settings_synced_at timestamptz;

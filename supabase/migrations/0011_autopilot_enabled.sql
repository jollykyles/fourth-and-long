-- Distinguishes an ESPN league connected for the free, read-only dashboard
-- (app/(app)/leagues/connect/espn) from one connected for the paid
-- Auto-Pilot tier (app/(app)/extension/autopilot-connect) — both write to
-- the same `leagues` row shape (platform='espn' with encrypted
-- espn_s2/SWID), so without this flag there's no way to tell "has a
-- connection" from "has Auto-Pilot on" for the extension's proactive
-- connect prompt to check against.
alter table leagues add column autopilot_enabled boolean not null default false;

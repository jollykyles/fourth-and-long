-- Opt-out for the daily Auto-Pilot digest email (lib/notifications/
-- autopilotDigest.ts) — defaults true (opted in) since this is a service
-- notification about actions already taken on the user's own account, not
-- marketing, but still needs a real off switch.
alter table profiles add column digest_emails_enabled boolean not null default true;

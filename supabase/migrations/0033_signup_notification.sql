-- Real gap found 2026-09-25: a new signup was only ever discovered by
-- accident, with no alert anywhere. profiles rows are created by a pure
-- DB trigger (0002_profile_on_signup.sql's handle_new_user), deliberately
-- decoupled from application code so it fires for every signup path
-- without depending on client code running afterward — that robustness
-- reasoning is worth keeping, so this doesn't add a second insert path
-- into profiles just to hang a notification off it. Instead, a small
-- poll-and-mark cron (app/api/cron/notify-new-signups) picks up any row
-- with signup_notified = false, emails it, and flips the flag — same
-- CRON_SECRET-gated GitHub Actions pattern every other intraday job here
-- already uses, not new infrastructure.
--
-- Existing rows backfilled to true in the same migration — this is about
-- being told about NEW signups going forward, not retroactively alerting
-- on every account that already existed.
alter table profiles add column signup_notified boolean not null default false;
update profiles set signup_notified = true;

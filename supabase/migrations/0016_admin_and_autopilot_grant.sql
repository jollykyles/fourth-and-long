-- Two things needed before real billing (Lemon Squeezy) exists: a way for
-- the founder to actually access an admin surface, and a way to grant a
-- specific user real Auto-Pilot entitlement without fabricating a fake row
-- in `subscriptions` (that table's shape — ls_subscription_id,
-- ls_customer_id, both not null unique — is specifically Lemon Squeezy's,
-- not a generic entitlement flag; hand-inserting fake LS ids there would
-- collide with or confuse the real thing once it exists). See
-- lib/subscriptions/hasActiveAutopilot.ts for how autopilot_admin_grant is
-- checked as a third, independent path alongside AUTOPILOT_DEV_BYPASS
-- (dev-only) and a real subscription (production, once billing exists).
alter table profiles add column is_admin boolean not null default false;
alter table profiles add column autopilot_admin_grant boolean not null default false;

-- Singleton row (id is always 1) holding site-wide toggles the admin center
-- controls — currently just whether new signups are allowed. Enforced at
-- the app layer (the signup page checks this before calling
-- supabase.auth.signUp); this does NOT block a direct call to Supabase's
-- own Auth API using the public anon key, which is a real, separate
-- limitation — the durable fix for that is the Supabase Dashboard's own
-- "Allow new users to sign up" toggle, outside this app's control.
create table app_settings (
  id int primary key default 1,
  signups_enabled boolean not null default true,
  constraint app_settings_singleton check (id = 1)
);
insert into app_settings (id, signups_enabled) values (1, true);

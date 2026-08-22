-- Replaces the never-used Lemon Squeezy-shaped subscriptions table (zero
-- real rows ever written — confirmed before dropping) with one shaped for
-- Stripe Managed Payments, which is what this project actually integrates
-- against. Two plans, not one: "monthly" (a real recurring Stripe
-- Subscription, tracked via stripe_subscription_id + current_period_end)
-- and "season" (a one-time Stripe Checkout payment, no subscription object
-- at all — stripe_subscription_id stays null, and expiry is NOT stored per
-- row here; see app_settings.season_pass_expires_at below for why).
drop table if exists subscriptions;

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  stripe_customer_id text not null,
  stripe_checkout_session_id text not null,
  -- Null for a "season" purchase (a one-time payment, not a Subscription
  -- object) — only ever set for "monthly".
  stripe_subscription_id text,
  plan text not null check (plan in ('monthly', 'season')),
  status text not null check (status in ('active', 'canceled', 'expired')),
  -- Only meaningful for "monthly" — Stripe's own current_period_end,
  -- refreshed on every customer.subscription.updated webhook. A "season"
  -- row's real expiry is the shared app_settings.season_pass_expires_at
  -- instead (every season-pass buyer expires on the same date, an admin
  -- setting rather than something computed/stored per purchase).
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on subscriptions (user_id);
create unique index on subscriptions (stripe_subscription_id) where stripe_subscription_id is not null;
alter table subscriptions enable row level security;
create policy "own subscriptions" on subscriptions for select using (auth.uid() = user_id);

-- Admin-adjustable season-pass cutoff (app_settings is the same singleton
-- row 0016_admin_and_autopilot_grant.sql already created for
-- signups_enabled) — deliberately not hardcoded to a specific date, since
-- "week 18" moves every year and this table's the one place already
-- wired into the admin center for exactly this kind of manual control.
alter table app_settings add column season_pass_expires_at timestamptz;

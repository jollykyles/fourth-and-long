-- Real gap found during a general product audit, 2026-09-02: a declined
-- card (Stripe's own `past_due` status, during its normal dunning retry
-- window, BEFORE a subscription is actually cancelled) was being collapsed
-- into this project's `canceled` status by the webhook handler
-- (app/api/webhooks/stripe/route.ts) — Auto-Pilot stopped immediately
-- with zero distinction from a genuine cancellation, and nothing anywhere
-- told the user why. `past_due` is now its own real status: still not
-- entitled (lib/subscriptions/hasActiveAutopilot.ts only ever counts
-- `active`), but distinguishable so the account page can tell a user
-- their card needs attention instead of showing the same "upgrade" prompt
-- as someone who never subscribed at all.
do $$
declare
  status_constraint text;
begin
  select conname into status_constraint
    from pg_constraint
    where conrelid = 'subscriptions'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%status%';
  execute format('alter table subscriptions drop constraint %I', status_constraint);
end $$;

alter table subscriptions add constraint subscriptions_status_check
  check (status in ('active', 'past_due', 'canceled', 'expired'));

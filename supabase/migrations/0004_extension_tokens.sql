-- Long-lived bearer tokens for the browser extension. A Supabase session
-- JWT is short-lived and awkward to keep fresh from a Manifest V3
-- background service worker (no reliable persistent context to run a
-- refresh timer in) — a separate token, like a personal access token, is
-- the standard pattern for a long-lived programmatic client instead of an
-- interactive browser session. Only the hash is ever stored; the plaintext
-- is returned once, at mint time, by /api/extension/auth.
create table extension_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index on extension_tokens (token_hash) where revoked_at is null;

alter table extension_tokens enable row level security;
create policy "own extension tokens" on extension_tokens for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

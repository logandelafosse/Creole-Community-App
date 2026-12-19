-- 0065 A limit on the apple-token function (review of the apple-token PR).
--
-- apple-token sends the member's code to Apple with the app's client secret
-- before anything is stored, so a member could make it send Apple any string,
-- over and over, and get the app's client rate-limited by Apple, which would
-- hold up token revocations when accounts are deleted. The function now calls
-- api.admit_apple_token first: one exchange per account per
-- identity.apple_token_min_seconds. Every admitted try counts, whether or not
-- Apple accepts the code. (The function also refuses a caller with no Apple
-- identity before this; that check is in the function, from Supabase Auth.)
--
-- Placeholder (Logan to confirm): identity.apple_token_min_seconds = 60. A real
-- sign-in sends one code, so a minute only slows repeated calls.

insert into kernel.config (key, value) values
  ('identity.apple_token_min_seconds', '60')
on conflict (key) do nothing;

create table identity.apple_token_attempts (
  account_id uuid primary key references identity.accounts (account_id) on delete cascade,
  attempted_at timestamptz not null default now()
);
alter table identity.apple_token_attempts enable row level security;
revoke all on identity.apple_token_attempts from public, anon, authenticated, service_role;

-- True, and the try is recorded, unless the account's last admitted try is
-- newer than identity.apple_token_min_seconds.
create function identity.admit_apple_token(account uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  gap integer := greatest(0, kernel.config_int('identity.apple_token_min_seconds', 60));
begin
  insert into identity.apple_token_attempts as t (account_id, attempted_at)
  values (admit_apple_token.account, now())
  on conflict (account_id) do update set attempted_at = excluded.attempted_at
    where t.attempted_at <= now() - make_interval(secs => gap);
  return found;
exception when foreign_key_violation then
  raise exception 'kv:not_found' using errcode = '23503';
end
$$;

-- Purge step: the account's last try time.
create function identity.purge_apple_token_attempts(account uuid)
returns void
language sql
set search_path = ''
as $$
  delete from identity.apple_token_attempts t where t.account_id = purge_apple_token_attempts.account
$$;

insert into kernel.purge_steps (sort, module, fn) values
  (106, 'identity', 'identity.purge_apple_token_attempts(uuid)');

revoke execute on function
  identity.admit_apple_token(uuid), identity.purge_apple_token_attempts(uuid)
from public, anon, authenticated, service_role;

-- api: for the apple-token Edge Function, service role only ------------------------------

create function api.admit_apple_token(account uuid)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select identity.admit_apple_token(admit_apple_token.account)
$$;

revoke execute on function api.admit_apple_token(uuid) from public, anon, authenticated;
grant execute on function api.admit_apple_token(uuid) to service_role;

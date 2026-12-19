-- 0064 Sign in with Apple tokens (App Store guideline 5.1.1(v); K98 follow-up).
--
-- At Sign in with Apple on iOS the app sends Apple's one-time authorization
-- code to the apple-token Edge Function, which exchanges it at Apple for a
-- refresh token and stores it here (api.store_apple_token). When the account
-- is purged, delete-account reads it back (api.apple_refresh_token) and
-- revokes it at Apple first; the purge step below then deletes it. Both RPCs
-- are service_role only: no member can read, write or replace a token.
--
-- Where Supabase Vault exists (every hosted project, the CI image) the token
-- is kept as a Vault secret, encrypted at rest, and the row holds only the
-- secret's id; the local stand-in database has no Vault and keeps the token in
-- the row. Either way the table has RLS on and no grants: only these
-- functions, run as their owner, touch it. Deleting a row (the purge, or the
-- account's cascade) deletes its Vault secret too.
--
-- Placeholder (Logan to confirm): identity.apple_revoke_retry_days = 3. A
-- revocation that fails (Apple down, refused, a wrong key, or the Apple
-- secrets unset) holds the account's purge and is retried by the next daily
-- run, until this many days after its purge_at; after that the purge goes on
-- without it (apple_failed, logged at error level).

insert into kernel.config (key, value) values
  ('identity.apple_revoke_retry_days', '3')
on conflict (key) do nothing;

create table identity.apple_tokens (
  account_id uuid primary key references identity.accounts (account_id) on delete cascade,
  -- Vault secret holding the refresh token, where Vault exists.
  secret_id uuid,
  -- The refresh token itself, only where Vault does not exist.
  refresh_token text,
  created_at timestamptz not null default now(),
  check ((secret_id is null) <> (refresh_token is null))
);
alter table identity.apple_tokens enable row level security;
revoke all on identity.apple_tokens from public, anon, authenticated, service_role;

create function identity.vault_on()
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'vault' and p.proname = 'create_secret')
$$;

-- Deletes a token's Vault secret with its row. Where the owner may not delete
-- from vault.secrets, the secret is blanked instead.
create function identity.apple_token_gone()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.secret_id is not null then
    begin
      execute 'delete from vault.secrets where id = $1' using old.secret_id;
    exception when insufficient_privilege then
      execute 'select vault.update_secret($1, $2)' using old.secret_id, '';
    end;
  end if;
  return old;
end
$$;

create trigger apple_token_gone after delete on identity.apple_tokens
for each row execute function identity.apple_token_gone();

-- Keeps the newest token for the account (a later sign-in replaces it).
create function identity.store_apple_token(account uuid, refresh_token text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  old_secret uuid;
  secret uuid;
begin
  if store_apple_token.refresh_token is null
     or length(store_apple_token.refresh_token) not between 1 and 4096 then
    raise exception 'kv:invalid';
  end if;
  -- One store per account at a time, so no Vault secret is left behind.
  perform from identity.accounts a where a.account_id = store_apple_token.account
  for no key update;
  if not found then
    raise exception 'kv:not_found' using errcode = '23503';
  end if;
  select t.secret_id into old_secret from identity.apple_tokens t
  where t.account_id = store_apple_token.account;

  if identity.vault_on() then
    if old_secret is not null then
      execute 'select vault.update_secret($1, $2)'
        using old_secret, store_apple_token.refresh_token;
      secret := old_secret;
    else
      execute 'select vault.create_secret($1)' into secret using store_apple_token.refresh_token;
    end if;
    insert into identity.apple_tokens (account_id, secret_id, refresh_token)
    values (store_apple_token.account, secret, null)
    on conflict (account_id) do update
      set secret_id = excluded.secret_id, refresh_token = null, created_at = now();
  else
    insert into identity.apple_tokens (account_id, secret_id, refresh_token)
    values (store_apple_token.account, null, store_apple_token.refresh_token)
    on conflict (account_id) do update
      set secret_id = null, refresh_token = excluded.refresh_token, created_at = now();
  end if;
end
$$;

create function identity.apple_refresh_token(account uuid)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  t identity.apple_tokens;
  token text;
begin
  select x.* into t from identity.apple_tokens x where x.account_id = apple_refresh_token.account;
  if t.account_id is null then
    return null;
  end if;
  if t.secret_id is null then
    return t.refresh_token;
  end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where id = $1'
    into token using t.secret_id;
  return token;
end
$$;

-- Purge step: after delete-account has revoked the token at Apple.
create function identity.purge_apple_token(account uuid)
returns void
language sql
set search_path = ''
as $$
  delete from identity.apple_tokens t where t.account_id = purge_apple_token.account
$$;

insert into kernel.purge_steps (sort, module, fn) values
  (105, 'identity', 'identity.purge_apple_token(uuid)');

revoke execute on function
  identity.vault_on(), identity.apple_token_gone(), identity.store_apple_token(uuid, text),
  identity.apple_refresh_token(uuid), identity.purge_apple_token(uuid)
from public, anon, authenticated, service_role;

-- api: for the apple-token and delete-account Edge Functions, service role only ----------

create function api.store_apple_token(account uuid, refresh_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform identity.store_apple_token(store_apple_token.account, store_apple_token.refresh_token);
end
$$;

-- The stored token (null if none), and whether the revoke retries are over:
-- identity.apple_revoke_retry_days have passed since the account's purge_at.
create function api.apple_refresh_token(account uuid)
returns table (refresh_token text, give_up boolean)
language sql
security definer
set search_path = ''
as $$
  select identity.apple_refresh_token(apple_refresh_token.account),
    coalesce((
      select a.purge_at + make_interval(
               days => greatest(0, kernel.config_int('identity.apple_revoke_retry_days', 3)))
             <= now()
      from identity.accounts a where a.account_id = apple_refresh_token.account), false)
$$;

revoke execute on function api.store_apple_token(uuid, text), api.apple_refresh_token(uuid)
from public, anon, authenticated;
grant execute on function api.store_apple_token(uuid, text), api.apple_refresh_token(uuid)
to service_role;

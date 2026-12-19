-- Sign in with Apple tokens (App Store guideline 5.1.1(v)). The apple-token
-- function stores the refresh token Apple gives for the code the app sends at
-- sign-in (api.store_apple_token); delete-account reads it back
-- (api.apple_refresh_token) to revoke it before the purge, which deletes it.
-- Only service_role runs either RPC. Where Vault exists (Supabase, CI) the
-- token is a Vault secret and the table holds its id; elsewhere (local stand-in)
-- the table holds the token. No member can read or write the table.
begin;
select plan(31);

create function pg_temp.try(sql text) returns text
language plpgsql as $$
begin
  execute sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end $$;

create function pg_temp.as_member(account uuid, sql text) returns text
language plpgsql as $$
begin
  perform tests.set_member(account);
  execute sql;
  perform tests.reset_role();
  return 'ok';
exception when others then
  perform tests.reset_role();
  return sqlstate || ' ' || sqlerrm;
end $$;

create function pg_temp.vault_on() returns boolean
language sql as $$
  select exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'vault' and p.proname = 'create_secret')
$$;

-- The token api.apple_refresh_token reads, and whether its retries are over.
create function pg_temp.read(account uuid) returns text
language sql as $$ select refresh_token from api.apple_refresh_token(account) $$;
create function pg_temp.give_up(account uuid) returns boolean
language sql as $$ select give_up from api.apple_refresh_token(account) $$;

-- How many Vault secrets hold `token` (0 without Vault).
create function pg_temp.vault_holds(token text) returns bigint
language plpgsql as $$
declare
  n bigint := 0;
begin
  if pg_temp.vault_on() then
    execute 'select count(*) from vault.decrypted_secrets where decrypted_secret = $1'
      into n using token;
  end if;
  return n;
end $$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_

-- The table: RLS on, no grants to anyone but its owner ---------------------------------------

select ok((select relrowsecurity from pg_class where oid = 'identity.apple_tokens'::regclass),
  'RLS is on for identity.apple_tokens');
select is(
  array(select distinct grantee::text from information_schema.role_table_grants
        where table_schema = 'identity' and table_name = 'apple_tokens'
          and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC') order by 1),
  '{}'::text[], 'no table grants to anon, authenticated, service_role or public');

-- Who may run the RPCs -------------------------------------------------------------------------

select ok(has_function_privilege('service_role', 'api.store_apple_token(uuid,text)', 'execute'),
  'service_role may store a token');
select ok(has_function_privilege('service_role', 'api.apple_refresh_token(uuid)', 'execute'),
  'service_role may read a token');
select ok(not has_function_privilege('authenticated', 'api.store_apple_token(uuid,text)', 'execute')
      and not has_function_privilege('anon', 'api.store_apple_token(uuid,text)', 'execute'),
  'members and anon may not store a token');
select ok(not has_function_privilege('authenticated', 'api.apple_refresh_token(uuid)', 'execute')
      and not has_function_privilege('anon', 'api.apple_refresh_token(uuid)', 'execute'),
  'members and anon may not read a token');
select ok(not has_function_privilege('service_role', 'identity.store_apple_token(uuid,text)', 'execute')
      and not has_function_privilege('authenticated', 'identity.apple_refresh_token(uuid)', 'execute')
      and not has_function_privilege('service_role', 'identity.purge_apple_token(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'identity.apple_token_gone()', 'execute')
      and not has_function_privilege('service_role', 'identity.apple_token_gone()', 'execute'),
  'the module functions run only inside the api RPCs and the purge');

select matches(pg_temp.as_member(:'a_id',
  format('select api.store_apple_token(%L, %L)', :'a_id', 'member-made')),
  '^42501', 'a member calling the store RPC for themselves is refused');
select matches(pg_temp.as_member(:'a_id', 'select count(*) from identity.apple_tokens'),
  '^42501', 'a member cannot read the table');

-- Store, read, replace -------------------------------------------------------------------------

select tests.set_service();
select lives_ok(format('select api.store_apple_token(%L, %L)', :'a_id', 'rt-a-1'),
  'service_role stores a refresh token');
select is(pg_temp.read(:'a_id'), 'rt-a-1', 'and reads it back');
select is(pg_temp.read(:'b_id'), null, 'an account with no token reads null');
select lives_ok(format('select api.store_apple_token(%L, %L)', :'a_id', 'rt-a-2'),
  'a later sign-in replaces the token');
select is(pg_temp.read(:'a_id'), 'rt-a-2', 'the newest token is read');
select matches(pg_temp.try(format('select api.store_apple_token(%L, %L)', :'b_id', '')),
  'kv:invalid', 'an empty token is refused');
select matches(pg_temp.try(format('select api.store_apple_token(%L, %L)', gen_random_uuid(), 'x')),
  '^23503', 'a token for an unknown account is refused');
select tests.reset_role();

select is((select count(*) from identity.apple_tokens where account_id = :'a_id'), 1::bigint,
  'one row per account');
select ok(
  case when pg_temp.vault_on()
       then (select refresh_token is null and secret_id is not null
             from identity.apple_tokens where account_id = :'a_id')
            and pg_temp.vault_holds('rt-a-1') = 0 and pg_temp.vault_holds('rt-a-2') = 1
       else (select refresh_token = 'rt-a-2' and secret_id is null
             from identity.apple_tokens where account_id = :'a_id') end,
  'with Vault the token is only a Vault secret (the replaced one is gone); without, it is the column');

-- The purge deletes it -------------------------------------------------------------------------

select ok(exists (select from kernel.purge_steps where fn = 'identity.purge_apple_token(uuid)'::regprocedure
                  and sort < (select sort from kernel.purge_steps
                              where fn = 'identity.purge_account(uuid)'::regprocedure)),
  'the purge removes the token before the account');

-- The revoke retry cap: identity.apple_revoke_retry_days (seeded 3) after purge_at.
select is(kernel.config_int('identity.apple_revoke_retry_days', 0), 3,
  'the retry cap is seeded (placeholder 3 days)');
select is(pg_temp.give_up(:'a_id'), false, 'no purge date: the retries are not over');
select identity.request_deletion(:'a_id');
update identity.accounts set purge_at = now() - interval '1 hour' where account_id = :'a_id';
select is(pg_temp.give_up(:'a_id'), false, 'just due: the purge waits for the revocation');
update identity.accounts set purge_at = now() - interval '3 days 1 minute' where account_id = :'a_id';
select is(pg_temp.give_up(:'a_id'), true, 'three days past purge_at: the retries are over');
update kernel.config set value = '5' where key = 'identity.apple_revoke_retry_days';
select is(pg_temp.give_up(:'a_id'), false, 'the cap follows the config');
select is(pg_temp.give_up(gen_random_uuid()), false, 'an unknown account reads no token, no give-up');
select tests.set_service();
select lives_ok(format('select api.purge_account(%L)', :'a_id'), 'the account is purged');
select tests.reset_role();
select is((select count(*) from identity.apple_tokens where account_id = :'a_id'), 0::bigint,
  'its token row is gone');
select is(pg_temp.vault_holds('rt-a-2'), 0::bigint, 'and so is its Vault secret');

-- Where the owner may not delete from vault.secrets the trigger blanks the
-- secret instead. Simulated on the stand-in database: a Vault stand-in and a
-- role that may delete token rows but not Vault secrets. Where the real Vault
-- exists (CI, hosted) its grants are Supabase's, so this is skipped there.
create function pg_temp.blank_fallback(account uuid) returns setof text
language plpgsql as $$
declare
  sid uuid := gen_random_uuid();
  who text := 'kv_apple_t_' || txid_current();
begin
  if to_regnamespace('vault') is not null then
    return next skip('Vault exists here; the fallback is simulated on the stand-in database', 3);
    return;
  end if;
  create schema vault;
  create table vault.secrets (id uuid primary key, secret text not null);
  create function vault.update_secret(secret_id uuid, new_secret text) returns void
  language sql security definer set search_path = ''
  as 'update vault.secrets set secret = new_secret where id = secret_id';
  insert into vault.secrets (id, secret) values (sid, 'rt-b-vault');
  insert into identity.apple_tokens (account_id, secret_id) values (account, sid);

  execute format('create role %I nologin bypassrls', who);
  execute format('grant usage on schema identity, vault to %I', who);
  execute format('grant select, delete on identity.apple_tokens to %I', who);
  execute format('grant execute on function vault.update_secret(uuid, text) to %I', who);
  return next ok(not has_table_privilege(who, 'vault.secrets', 'delete'),
    'the stand-in role may not delete Vault secrets');
  execute format('set local role %I', who);
  delete from identity.apple_tokens t where t.account_id = account;
  reset role;
  return next is((select count(*) from identity.apple_tokens t where t.account_id = account),
    0::bigint, 'without delete on vault.secrets the token row is still deleted');
  return next is((select secret from vault.secrets where id = sid), '',
    'and its Vault secret is blanked instead');
end $$;
select * from pg_temp.blank_fallback(:'b_id');

select * from finish();
rollback;

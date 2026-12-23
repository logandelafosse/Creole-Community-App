-- The apple-token limit (0065): api.admit_apple_token admits one exchange per
-- account per identity.apple_token_min_seconds, before the function sends a
-- code to Apple. Service role only; the purge removes the account's try time.
begin;
select plan(12);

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

-- New functions start closed (0085); these helpers also run under switched roles.
grant execute on all functions in schema pg_temp to public;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_

select ok((select relrowsecurity from pg_class where oid = 'identity.apple_token_attempts'::regclass)
      and not has_table_privilege('authenticated', 'identity.apple_token_attempts', 'select')
      and not has_table_privilege('service_role', 'identity.apple_token_attempts', 'select'),
  'RLS is on and no one but the owner reads the try times');
select ok(has_function_privilege('service_role', 'api.admit_apple_token(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'api.admit_apple_token(uuid)', 'execute')
      and not has_function_privilege('anon', 'api.admit_apple_token(uuid)', 'execute'),
  'only service_role runs api.admit_apple_token');
select ok(not has_function_privilege('service_role', 'identity.admit_apple_token(uuid)', 'execute')
      and not has_function_privilege('service_role', 'identity.purge_apple_token_attempts(uuid)', 'execute'),
  'the module functions run only inside the api RPC and the purge');
select matches(pg_temp.as_member(:'a_id', format('select api.admit_apple_token(%L)', :'a_id')),
  '^42501', 'a member calling the RPC for themselves is refused');
select is(kernel.config_int('identity.apple_token_min_seconds', 0), 60,
  'the gap is seeded (placeholder 60 seconds)');

select tests.set_service();
select is(api.admit_apple_token(:'a_id'), true, 'a first try is admitted');
select is(api.admit_apple_token(:'a_id'), false, 'a second try within the gap is refused');
select is(api.admit_apple_token(:'b_id'), true, 'another account is counted apart');
select matches(pg_temp.try(format('select api.admit_apple_token(%L)', gen_random_uuid())),
  'kv:not_found', 'an unknown account is refused');
select tests.reset_role();

update identity.apple_token_attempts set attempted_at = now() - interval '61 seconds'
where account_id = :'a_id';
select tests.set_service();
select is(api.admit_apple_token(:'a_id'), true, 'once the gap has passed, a try is admitted again');
select tests.reset_role();

select ok(exists (select from kernel.purge_steps
                  where fn = 'identity.purge_apple_token_attempts(uuid)'::regprocedure
                    and sort < (select sort from kernel.purge_steps
                                where fn = 'identity.purge_account(uuid)'::regprocedure)),
  'the purge removes the try time before the account');
select identity.purge_apple_token_attempts(:'a_id');
select is((select count(*) from identity.apple_token_attempts where account_id = :'a_id'), 0::bigint,
  'the purge step deletes the account''s row');

select * from finish();
rollback;

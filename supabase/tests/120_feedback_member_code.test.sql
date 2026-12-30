-- US-FB-06: the review screen shows a member their own feedback member code
-- (api.feedback_member_code, 0083). It is the code admit_feedback attaches to
-- the member's problems (feedback.member_code_for), made on first use and the
-- same on every call; null while feedback.attach_member_code is off. Members
-- only: a visitor cannot call it, a token without an account is
-- kv:unauthenticated and an under-age account is kv:forbidden. It changes
-- state (it may make the row), so it is listed under write_listed with a
-- reason (supabase/invariant_exemptions.sql, owner-approved).
begin;
select plan(20);
-- 0169 turned member codes off, since a public issue carries none. They still work when on.
update kernel.config set value = 'true' where key = 'feedback.attach_member_code';

-- Runs sql as the given role ('anon', 'service', or a member's account id).
create function pg_temp.as_role(who text, sql text) returns text
language plpgsql as $$
declare
  out text;
begin
  if who = 'anon' then perform tests.set_anon();
  elsif who = 'service' then perform tests.set_service();
  else perform tests.set_member(who::uuid);
  end if;
  execute sql into out;
  perform tests.reset_role();
  return out;
exception when others then
  perform tests.reset_role();
  return sqlstate || ' ' || sqlerrm;
end $$;

-- Runs sql as an authenticated token that names no account.
create function pg_temp.no_account(sql text) returns text
language plpgsql as $$
begin
  perform tests.reset_role();
  perform set_config('request.jwt.claims', '{"role": "authenticated"}', true);
  execute 'set local role authenticated';
  execute sql;
  perform tests.reset_role();
  return 'ok';
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

create function pg_temp.code(who text) returns text
language sql as $$ select pg_temp.as_role(who, 'select api.feedback_member_code()') $$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_account() as id \gset minor_
select identity.advance(:'minor_id', 'age_minor') as _ \gset

-- Who may call it ------------------------------------------------------------------------

select ok(has_function_privilege('authenticated', 'api.feedback_member_code()', 'execute'),
  'members can read their code');
select ok(not has_function_privilege('anon', 'api.feedback_member_code()', 'execute')
      and not has_function_privilege('service_role', 'api.feedback_member_code()', 'execute')
      and not exists (
        select from pg_proc p,
          aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
        where p.oid = 'api.feedback_member_code()'::regprocedure
          and x.grantee = 0 and x.privilege_type = 'EXECUTE'),
  'visitors, the server and PUBLIC cannot call it');
select ok(not has_function_privilege('authenticated', 'feedback.feedback_member_code(uuid)', 'execute')
      and not has_function_privilege('anon', 'feedback.feedback_member_code(uuid)', 'execute')
      and not has_function_privilege('service_role', 'feedback.feedback_member_code(uuid)', 'execute'),
  'no API role calls the module function directly');
select matches(pg_temp.code('anon'), '^42501', 'a visitor calling it is refused');

-- The caller's own code ------------------------------------------------------------------

select pg_temp.code(:'a_id') as code \gset a_
select matches(:'a_code'::text, '^M-[23456789A-HJKMNP-Z]{5}$',
  'a member reads a code: M- and five characters from the code alphabet');
select is(pg_temp.code(:'a_id'), :'a_code', 'the code is the same on every call');
select is((select count(*)::integer from feedback.member_codes where account_id = :'a_id'), 1,
  'the first read makes one row for the caller');
select is((select code from feedback.member_codes where account_id = :'a_id'), :'a_code',
  'the code read is the caller''s own row');
select isnt(pg_temp.code(:'b_id'), :'a_code', 'another member reads another code');
select is((select count(*)::integer from feedback.member_codes
           where account_id in (:'a_id', :'b_id')), 2,
  'each member''s read touches only their own row');

-- The same code the send attaches ----------------------------------------------------------

select is(
  (select api.admit_feedback(gen_random_uuid(), :'a_id', null, null, 'problem', null, false,
          false, null, '{}') ->> 'member_code'),
  :'a_code', 'admit_feedback attaches the code the review screen showed');

-- The switch -------------------------------------------------------------------------------

update kernel.config set value = 'false' where key = 'feedback.attach_member_code';
select is(pg_temp.code(:'a_id'), null::text, 'with attach_member_code off, no code is shown');
select tests.make_member() as id \gset c_
select is(pg_temp.code(:'c_id'), null::text, 'with attach_member_code off, a new member gets none');
select is((select count(*)::integer from feedback.member_codes where account_id = :'c_id'), 0,
  'with attach_member_code off, no row is made');
update kernel.config set value = 'true' where key = 'feedback.attach_member_code';

-- Refusals ---------------------------------------------------------------------------------

select is(pg_temp.no_account('select api.feedback_member_code()'), 'kv:unauthenticated',
  'a token without an account is kv:unauthenticated');
select matches(pg_temp.code(:'minor_id'), 'kv:forbidden',
  'an under-age account is kv:forbidden (it can use nothing but its gate)');
select gen_random_uuid() as id \gset gone_
select matches(pg_temp.code(:'gone_id'), 'kv:not_found',
  'a token whose account row does not exist is kv:not_found');
select is((select count(*)::integer from feedback.member_codes where account_id = :'gone_id'), 0,
  'and no member_codes row is made for it');

-- The structural rules ---------------------------------------------------------------------

select is(
  array(select e.rule from kernel.invariant_exemptions e
        where e.object = 'api.feedback_member_code()' order by 1),
  array['write_listed'], 'the one reviewed exemption is write_listed, with no admit or emit row');

select is(
  array(select rule || ':' || object from tests.invariant_violations()
        where object ~ 'feedback' order by 1),
  '{}'::text[],
  'api.feedback_member_code is listed under write_listed, and no feedback object breaks a rule');

select * from finish();
rollback;

-- K90: the admin screen's reads: own roles, the sign-up mode, invite codes
-- with their use counts, and accounts waiting for approval.
begin;
select plan(18);

update kernel.config set value = '"approval"' where key = 'identity.signup_mode';

select tests.make_member() as id \gset admin_
insert into identity.roles (account_id, role) values (:'admin_id', 'admin');
select tests.make_member() as id \gset member_
select tests.make_member() as id \gset mod_
insert into identity.roles (account_id, role) values (:'mod_id', 'moderator');

-- Runs an api call as an account and returns its value or its error text.
create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- Own roles -----------------------------------------------------------------------

select is(pg_temp.as_account(:'admin_id', 'select api.get_my_roles()::text'), '{admin}',
  'an admin reads its own role');
select is(pg_temp.as_account(:'member_id', 'select api.get_my_roles()::text'), '{}',
  'a member has no community role');
select is(pg_temp.as_account(:'mod_id', 'select api.get_my_roles()::text'), '{moderator}',
  'a moderator reads only its own role');
select tests.make_account() as id \gset gate_
select is(pg_temp.as_account(:'gate_id', 'select api.get_my_roles()::text'), 'kv:not_active',
  'an account still at the gate is refused');
select ok(
  not has_function_privilege('anon', 'api.get_my_roles()', 'execute'),
  'a visitor cannot ask for roles');

-- Refused for everyone but an admin ---------------------------------------------

select is(
  array[pg_temp.as_account(:'member_id', 'select api.get_signup_mode()'),
        pg_temp.as_account(:'member_id', 'select count(*) from api.list_invite_codes()'),
        pg_temp.as_account(:'member_id', 'select count(*) from api.list_pending_accounts()'),
        pg_temp.as_account(:'mod_id', 'select count(*) from api.list_pending_accounts()')],
  array['kv:forbidden', 'kv:forbidden', 'kv:forbidden', 'kv:forbidden'],
  'members and moderators get nothing from the admin reads');
select ok(
  not has_function_privilege('anon', 'api.get_signup_mode()', 'execute')
  and not has_function_privilege('anon', 'api.list_invite_codes(bigint)', 'execute')
  and not has_function_privilege('anon', 'api.list_pending_accounts()', 'execute'),
  'visitors cannot call the admin reads');

-- Sign-up mode ----------------------------------------------------------------------

select is(pg_temp.as_account(:'admin_id', 'select api.get_signup_mode()'), 'approval',
  'an admin reads the sign-up mode');
select pg_temp.as_account(:'admin_id', $$select api.set_signup_mode('open')$$);
select is(pg_temp.as_account(:'admin_id', 'select api.get_signup_mode()'), 'open',
  'the mode read follows a change');
select tests.make_account() as id \gset next_
select is(identity.advance(:'next_id', 'age_adult'), 'pending_rules',
  'the next sign-up after switching to open goes straight to the rules step');
select pg_temp.as_account(:'admin_id', $$select api.set_signup_mode('approval')$$);

-- Invite codes -----------------------------------------------------------------------

select tests.set_member(:'admin_id');
select api.create_invite_codes(2, 3);
select api.create_invite_codes(1, 1, now() + interval '2 days');
select (api.create_invite_codes(1, 5))[1] as code \gset used_
select tests.reset_role();
select tests.make_account() as id \gset r_
update kernel.config set value = '"invite_only"' where key = 'identity.signup_mode';
select identity.advance(:'r_id', 'age_adult');
select pg_temp.as_account(:'r_id', format('select state from api.redeem_invite(%L)', :'used_code'));
update kernel.config set value = '"approval"' where key = 'identity.signup_mode';

select tests.set_member(:'admin_id');
create temp table codes as select * from api.list_invite_codes();
select tests.reset_role();
select is((select count(*)::integer from codes), 4, 'an admin lists every code');
select is(
  (select array[max_uses, uses] from codes order by code_id desc limit 1),
  array[5, 1], 'newest first, with its use count');
select is(
  (select count(*)::integer from codes where expires_at is not null), 1,
  'the expiry is listed');
select ok(
  not exists (
    select from unnest((select proargnames from pg_catalog.pg_proc
                        where oid = 'api.list_invite_codes(bigint)'::regprocedure)) n
    where n like '%hash%' or n = 'code'),
  'the list never carries the code or its hash');

select tests.set_member(:'admin_id');
select is(
  (select count(*)::integer from api.list_invite_codes((select max(code_id) from codes))),
  3, 'a page starts after the code it is given');
select tests.reset_role();

-- Accounts waiting for approval ----------------------------------------------------

select tests.make_account('waiting@example.test') as id \gset w_
select tests.make_account() as id \gset x_
select tests.make_account() as id \gset y_
select identity.advance(:'w_id', 'age_adult'), identity.advance(:'x_id', 'age_adult'),
       identity.advance(:'y_id', 'age_adult');
update identity.accounts set state_changed_at = now() - interval '1 day' where account_id = :'w_id';
select pg_temp.as_account(:'admin_id', format('select api.approve_account(%L, false)', :'x_id'));

select tests.set_member(:'admin_id');
create temp table waiting as select * from api.list_pending_accounts();
select tests.reset_role();
select is(
  (select array_agg(account_id order by waiting_since) from waiting),
  array[:'w_id', :'y_id']::uuid[],
  'only accounts still waiting are listed, the longest wait first');
select is((select email from waiting where account_id = :'w_id'), 'waiting@example.test',
  'the admin sees the address the account signed in with');

select pg_temp.as_account(:'admin_id', format('select api.approve_account(%L, true)', :'w_id'));
select tests.set_member(:'admin_id');
select is((select count(*)::integer from api.list_pending_accounts()), 1,
  'an approved account leaves the list');
select tests.reset_role();

update kernel.config set value = '"invite_only"' where key = 'identity.signup_mode';
select * from finish();
rollback;

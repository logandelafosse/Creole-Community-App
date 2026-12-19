-- K30: invite codes, sign-up mode, approval and the daily cleanup.
begin;
select plan(24);

update kernel.config set value = '"invite_only"' where key = 'identity.signup_mode';

-- An admin.
select tests.make_member() as id \gset admin_
insert into identity.roles (account_id, role) values (:'admin_id', 'admin');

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

-- An account that has passed the age step.
create function pg_temp.at_invite() returns uuid
language plpgsql as $$
declare
  id uuid := tests.make_account();
begin
  perform identity.advance(id, 'age_adult');
  return id;
end $$;

-- Admin RPCs ----------------------------------------------------------------------

select tests.set_member(:'admin_id');
select array_length(api.create_invite_codes(3), 1) as n \gset
select tests.reset_role();
select is(:n, 3, 'an admin gets the number of codes asked for');

select tests.set_member(:'admin_id');
select (api.create_invite_codes(1, 2))[1] as code \gset two_
select (api.create_invite_codes(1, 1, now() + interval '1 day'))[1] as code \gset soon_
select tests.reset_role();
select matches(:'two_code'::text, '^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$',
  'a code is two groups of five clear characters');
select is(
  (select count(*)::integer from identity.invite_codes where code_hash = :'two_code'
     or code_hash like '%' || replace(:'two_code', '-', '') || '%'),
  0, 'the plain code is not stored');
select is(
  (select max_uses from identity.invite_codes where code_hash = identity.invite_hash(:'two_code')),
  2, 'its hash is stored with its use limit');

select tests.make_member() as id \gset member_
select is(
  array[pg_temp.as_account(:'member_id', 'select api.create_invite_codes(1)'),
        pg_temp.as_account(:'member_id', $$select api.set_signup_mode('open')$$),
        pg_temp.as_account(:'member_id', format('select api.approve_account(%L, true)', :'member_id'))],
  array['kv:forbidden', 'kv:forbidden', 'kv:forbidden'],
  'a member who is not an admin cannot call the admin RPCs');
select ok(
  not has_function_privilege('anon', 'api.create_invite_codes(integer,integer,timestamptz)', 'execute'),
  'a visitor cannot call them either');
select is(
  array[pg_temp.as_account(:'admin_id', 'select api.create_invite_codes(0)'),
        pg_temp.as_account(:'admin_id', $$select api.create_invite_codes(1, 1, now() - interval '1 day')$$),
        pg_temp.as_account(:'admin_id', $$select api.set_signup_mode('sometimes')$$)],
  array['kv:invalid', 'kv:invalid', 'kv:invalid'],
  'bad admin input is refused');

-- Redeeming -----------------------------------------------------------------------

select pg_temp.at_invite() as id \gset r1_
select pg_temp.at_invite() as id \gset r2_
select pg_temp.at_invite() as id \gset r3_
select is(pg_temp.as_account(:'r1_id', format('select state from api.redeem_invite(%L)', lower(:'two_code'))),
  'pending_rules', 'a good code, typed in lower case, moves the account to the rules step');
select is(pg_temp.as_account(:'r2_id', format('select state from api.redeem_invite(%L)', replace(:'two_code', '-', ' '))),
  'pending_rules', 'the second use of a two-use code works, with a space for the dash');
select is(pg_temp.as_account(:'r3_id', format('select error from api.redeem_invite(%L)', :'two_code')),
  'invite_used_up', 'the third use is refused as used up');
select is(pg_temp.as_account(:'r3_id', $$select error from api.redeem_invite('AAAAA-AAAAA')$$),
  'invite_invalid', 'a code that does not exist is refused as invalid');
select is((select access_state from identity.accounts where account_id = :'r3_id'), 'pending_invite',
  'a refused account stays at the invite step');
select is(
  (select count(*)::integer from identity.invite_redemptions r
   join identity.invite_codes c on c.id = r.code_id
   where c.code_hash = identity.invite_hash(:'two_code')),
  2, 'each use is recorded');

update identity.invite_codes set expires_at = now() - interval '1 minute'
where code_hash = identity.invite_hash(:'soon_code');
select is(pg_temp.as_account(:'r3_id', format('select error from api.redeem_invite(%L)', :'soon_code')),
  'invite_expired', 'an expired code is refused as expired');

select is(pg_temp.as_account(:'r1_id', format('select state from api.redeem_invite(%L)', :'two_code')),
  'kv:invalid_transition', 'an account past the invite step cannot redeem again');

-- The hourly limit counts refused tries too.
update kernel.config set value = '3' where key = 'identity.invite_attempts_per_hour';
select pg_temp.at_invite() as id \gset g_
select pg_temp.as_account(:'g_id', $$select error from api.redeem_invite('BBBBB-BBBBB')$$)
from generate_series(1, 3);
select is(pg_temp.as_account(:'g_id', format('select error from api.redeem_invite(%L)', :'soon_code')),
  'rate_limited', 'after the hourly number of tries, even a real code is refused');
update kernel.config set value = '10' where key = 'identity.invite_attempts_per_hour';

-- Sign-up mode --------------------------------------------------------------------

select is(pg_temp.as_account(:'admin_id', $$select api.set_signup_mode('open')$$), '',
  'an admin can open sign-up');
select tests.make_account() as id \gset o_
select is(identity.advance(:'o_id', 'age_adult'), 'pending_rules',
  'with sign-up open, a new adult goes straight to the rules step');

select pg_temp.as_account(:'admin_id', $$select api.set_signup_mode('approval')$$);
select tests.make_account() as id \gset w_
select tests.make_account() as id \gset x_
select identity.advance(:'w_id', 'age_adult'), identity.advance(:'x_id', 'age_adult');
select is(pg_temp.as_account(:'admin_id', format('select api.approve_account(%L, true)', :'w_id')),
  'pending_rules', 'an approved account goes to the rules step');
select is(pg_temp.as_account(:'admin_id', format('select api.approve_account(%L, false)', :'x_id')),
  'pending_approval', 'a turned-down account stays put until the cleanup');
select pg_temp.as_account(:'admin_id', $$select api.set_signup_mode('invite_only')$$);

-- Daily cleanup -------------------------------------------------------------------

select pg_temp.at_invite() as id \gset old_
select pg_temp.at_invite() as id \gset new_
update identity.accounts set state_changed_at = now() - interval '8 days' where account_id = :'old_id';
select tests.make_account() as id \gset minor_
select identity.advance(:'minor_id', 'age_minor');
update identity.accounts set purge_at = now() - interval '1 minute' where account_id = :'minor_id';

select is(identity.cleanup_pending(), 2,
  'the cleanup purges the stale invite account and the turned-down one');
select is(
  (select array_agg(id order by id) from auth.users where id in (:'old_id', :'new_id', :'x_id', :'minor_id', :'r3_id')),
  (select array_agg(i order by i) from unnest(array[:'new_id', :'r3_id', :'minor_id']::uuid[]) i),
  'recent invite-step accounts are kept, and age_ineligible ones are left to delete-account (0060)');
select is(
  (select count(*)::integer from kernel.domain_events
   where event_type = 'account.purged' and payload ->> 'account_id' in (:'old_id', :'x_id', :'minor_id')),
  2, 'each purge emits account.purged');
select is(
  (select status from kernel.job_runs where job = 'identity_cleanup_pending' order by id desc limit 1),
  'ok', 'the run is recorded');

select * from finish();
rollback;

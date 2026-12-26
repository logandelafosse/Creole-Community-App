-- An admin's control over invite codes (0099): cancelling a code, seeing who
-- used it, and the expiry the admin screen fills in.
begin;
select plan(27);

update kernel.config set value = '"invite_only"' where key = 'identity.signup_mode';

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

create function pg_temp.redeem(account uuid, code text) returns text language sql as $$
  select pg_temp.as_account(account,
    format('select coalesce(state, error) from api.redeem_invite(%L)', code)) $$;

-- The number of the newest code.
create function pg_temp.newest() returns bigint language sql as $$
  select max(id) from identity.invite_codes $$;

select tests.make_member() as id \gset admin_
select tests.make_member() as id \gset member_
select tests.make_member() as id \gset mod_
select tests.make_member() as id \gset susp_
select tests.make_member() as id \gset leaving_
insert into identity.roles (account_id, role) values
  (:'admin_id', 'admin'), (:'mod_id', 'moderator'), (:'susp_id', 'admin'), (:'leaving_id', 'admin');
insert into moderation.sanctions (account_id, kind, until)
values (:'susp_id', 'suspension', now() + interval '3 days');
select identity.suspend(:'susp_id');
select pg_temp.as_account(:'leaving_id', 'select api.request_deletion()');
select pg_temp.at_invite() as id \gset gate_

-- Cancelling ----------------------------------------------------------------------

select pg_temp.as_account(:'admin_id', 'select (api.create_invite_codes(1, 3))[1]') as code \gset a_
select pg_temp.newest() as id \gset a_
select pg_temp.at_invite() as id \gset r1_
select pg_temp.at_invite() as id \gset r2_
select is(pg_temp.redeem(:'r1_id', :'a_code'), 'pending_rules', 'fixture: one person joined with the code');

select is(
  array[pg_temp.as_account(:'member_id', format('select api.cancel_invite_code(%s)', :'a_id')),
        pg_temp.as_account(:'mod_id', format('select api.cancel_invite_code(%s)', :'a_id')),
        pg_temp.as_account(:'susp_id', format('select api.cancel_invite_code(%s)', :'a_id')),
        pg_temp.as_account(:'leaving_id', format('select api.cancel_invite_code(%s)', :'a_id')),
        pg_temp.as_account(:'gate_id', format('select api.cancel_invite_code(%s)', :'a_id'))],
  array['kv:forbidden', 'kv:forbidden', 'kv:suspended', 'kv:not_active', 'kv:not_active'],
  'a member, a moderator, a suspended admin, an admin who is leaving and an account at the gate cannot cancel a code');
select is((select cancelled_at from identity.invite_codes where id = :a_id), null,
  'and the code still works');
select ok(
  not has_function_privilege('anon', 'api.cancel_invite_code(bigint)', 'execute')
  and not has_function_privilege('anon', 'api.list_invite_uses(bigint)', 'execute')
  and not has_function_privilege('anon', 'api.get_invite_default_days()', 'execute')
  and not has_function_privilege('anon', 'api.list_invite_codes(bigint)', 'execute'),
  'a visitor cannot call the invite code functions');

select is(pg_temp.as_account(:'admin_id', format('select api.cancel_invite_code(%s)', :'a_id')), 'true',
  'an admin cancels a code');
select is(pg_temp.redeem(:'r2_id', :'a_code'), 'invite_expired',
  'a cancelled code is refused like an expired one');
select is((select uses from identity.invite_codes where id = :a_id), 1, 'and no use is counted');
select is((select access_state from identity.accounts where account_id = :'r1_id'), 'pending_rules',
  'the person who joined with it before stays');
select is(
  (select jsonb_agg(payload) from kernel.domain_events where event_type = 'invite_codes.cancelled'),
  jsonb_build_array(jsonb_build_object('code_id', :a_id, 'cancelled_by', :'admin_id'::uuid)),
  'one event is emitted, with ids only');

select is(pg_temp.as_account(:'admin_id', format('select api.cancel_invite_code(%s)', :'a_id')), 'false',
  'cancelling it again changes nothing');
select is(
  (select count(*)::integer from kernel.domain_events where event_type = 'invite_codes.cancelled'), 1,
  'and emits nothing');
select is(
  array[pg_temp.as_account(:'admin_id', 'select api.cancel_invite_code(0)'),
        pg_temp.as_account(:'admin_id', 'select api.cancel_invite_code(null)')],
  array['kv:not_found', 'kv:not_found'], 'a number no code has is refused');

select pg_temp.as_account(:'admin_id', 'select (api.create_invite_codes(1, 1))[1]') as code \gset b_
select pg_temp.newest() as id \gset b_
select is(pg_temp.redeem(:'r2_id', :'b_code'), 'pending_rules', 'fixture: a code is used up');
select is(pg_temp.as_account(:'admin_id', format('select api.cancel_invite_code(%s)', :'b_id')), 'false',
  'a used-up code has nothing to cancel');
select pg_temp.as_account(:'admin_id',
  'select (api.create_invite_codes(1, 1, now() + interval ''1 hour''))[1]') as code \gset c_
select pg_temp.newest() as id \gset c_
update identity.invite_codes set expires_at = now() - interval '1 minute' where id = :c_id;
select is(pg_temp.as_account(:'admin_id', format('select api.cancel_invite_code(%s)', :'c_id')), 'false',
  'nor has an expired one');

-- A redeem that began before the cancel and waited for it sees an earlier
-- now(): the refusal must not depend on comparing the two times.
select pg_temp.as_account(:'admin_id', 'select (api.create_invite_codes(1, 1))[1]') as code \gset d_
update identity.invite_codes set cancelled_at = now() + interval '1 second' where id = pg_temp.newest();
select is(pg_temp.redeem(:'gate_id', :'d_code'), 'invite_expired',
  'a redeem that waited for the cancel is refused');

-- No limit on staff actions stops an admin from cancelling a whole batch.
select is(
  (select count(*)::integer from kernel.config where key like 'moderation.limit\_moderate\_%'), 0,
  'the moderate action kind has no rate limit');
select pg_temp.as_account(:'admin_id', 'select cardinality(api.create_invite_codes(500))');
select is(
  (select count(*)::integer from identity.invite_codes c
   where c.created_at = now() and c.uses = 0 and c.cancelled_at is null
     and c.expires_at is null
     and pg_temp.as_account(:'admin_id', format('select api.cancel_invite_code(%s)', c.id)) = 'true'),
  500, 'an admin cancels 500 codes in a row');

-- The list shows it ---------------------------------------------------------------------

select is(
  pg_temp.as_account(:'admin_id', format(
    'select array_agg(code_id order by code_id)::text from api.list_invite_codes(%s)
     where cancelled_at is null', :c_id + 1)),
  format('{%s,%s}', :'b_id', :'c_id'), 'the code list says which codes were cancelled');

-- Who used a code ------------------------------------------------------------------------

select is(
  array[pg_temp.as_account(:'member_id', format('select count(*) from api.list_invite_uses(%s)', :'a_id')),
        pg_temp.as_account(:'mod_id', format('select count(*) from api.list_invite_uses(%s)', :'a_id')),
        pg_temp.as_account(:'susp_id', format('select count(*) from api.list_invite_uses(%s)', :'a_id')),
        pg_temp.as_account(:'leaving_id', format('select count(*) from api.list_invite_uses(%s)', :'a_id')),
        pg_temp.as_account(:'gate_id', format('select count(*) from api.list_invite_uses(%s)', :'a_id'))],
  array['kv:forbidden', 'kv:forbidden', 'kv:not_active', 'kv:not_active', 'kv:forbidden'],
  'only an active admin sees who used a code');

-- Members who joined with one code: one shown, one hidden by a moderator, one
-- who asked to be deleted, one whose account is erased.
insert into identity.invite_codes (code_hash, max_uses, uses) values ('e', 10, 5) returning id as id \gset e_
select tests.make_member() as id \gset u1_
select tests.make_member() as id \gset u2_
select tests.make_member() as id \gset u3_
select tests.make_member() as id \gset u4_
select pg_temp.as_account(:'u1_id', $$select api.update_my_profile('{"display_name": "Ada"}')::text$$);
select pg_temp.as_account(:'u2_id', $$select api.update_my_profile('{"display_name": "Bea"}')::text$$);
select pg_temp.as_account(:'u3_id', $$select api.update_my_profile('{"display_name": "Cal"}')::text$$);
insert into identity.invite_redemptions (code_id, account_id, redeemed_at) values
  (:e_id, :'u1_id', now() - interval '5 hours'), (:e_id, :'u2_id', now() - interval '4 hours'),
  (:e_id, :'u3_id', now() - interval '3 hours'), (:e_id, :'u4_id', now() - interval '2 hours'),
  (:e_id, :'gate_id', now() - interval '1 hour');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', actors.actor_of(:'u2_id'));
select pg_temp.as_account(:'u3_id', 'select api.request_deletion()');
delete from auth.users where id = :'u4_id';

select is(
  pg_temp.as_account(:'admin_id', format(
    $$select string_agg(coalesce(name, '-') || ' ' || access_state, ', ' order by used_at)
      from api.list_invite_uses(%s)$$, :'e_id')),
  'Ada active, Bea active, - deletion_pending, - pending_invite',
  'an admin sees who used a code: names of members, hidden ones too, and no name for an account that is leaving or has no profile yet');
select is(
  pg_temp.as_account(:'admin_id', format('select account_id::text from api.list_invite_uses(%s)', :'a_id')),
  :'r1_id', 'a cancelled code keeps its uses');
select is(
  pg_temp.as_account(:'admin_id', 'select count(*)::text from api.list_invite_uses(0)'),
  '0', 'a number no code has lists nobody');

-- The expiry the admin screen fills in -------------------------------------------------------

select is(pg_temp.as_account(:'admin_id', 'select api.get_invite_default_days()::text'), '14',
  'the default is 14 days');
update kernel.config set value = '30' where key = 'identity.invite_default_days';
select is(pg_temp.as_account(:'admin_id', 'select api.get_invite_default_days()::text'), '30',
  'and follows the setting');
select is(
  array[pg_temp.as_account(:'member_id', 'select api.get_invite_default_days()::text'),
        pg_temp.as_account(:'mod_id', 'select api.get_invite_default_days()::text'),
        pg_temp.as_account(:'susp_id', 'select api.get_invite_default_days()::text')],
  array['kv:forbidden', 'kv:forbidden', 'kv:not_active'], 'only an active admin reads it');
select pg_temp.as_account(:'admin_id', 'select (api.create_invite_codes(1))[1]');
select is((select expires_at from identity.invite_codes where id = pg_temp.newest()), null,
  'a code made with no expiry never expires');

select * from finish();
rollback;

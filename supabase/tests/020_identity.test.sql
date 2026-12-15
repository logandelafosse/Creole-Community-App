-- K26: accounts, the access-state machine, predicates, and what a pending
-- account can see.
begin;
select plan(61);

-- Start from a known sign-up mode and no rules.
update kernel.config set value = '"invite_only"' where key = 'identity.signup_mode';
delete from identity.rules_acceptances;
delete from identity.rules_versions;
delete from kernel.domain_events;

-- New auth users get exactly one account ------------------------------------

select tests.make_account() as id \gset a_
select is(
  (select count(*)::integer from identity.accounts where account_id = :'a_id'),
  1, 'a new auth user gets one account row'
);
select is(
  (select access_state from identity.accounts where account_id = :'a_id'),
  'pending_age', 'the account starts in pending_age'
);
select throws_ok(
  format('insert into identity.accounts (account_id) values (%L)', :'a_id'),
  '23505', null, 'a second account row for the same auth user is refused'
);

insert into auth.users (id, email, raw_user_meta_data)
values ('00000000-0000-4000-8000-000000000001', 'lang@example.test', '{"ui_language": "lou"}'),
       ('00000000-0000-4000-8000-000000000002', 'bad@example.test', '{"ui_language": "xx"}');
select is(
  (select ui_language from identity.accounts where account_id = '00000000-0000-4000-8000-000000000001'),
  'lou', 'the language chosen before sign-up is kept'
);
select is(
  (select ui_language from identity.accounts where account_id = '00000000-0000-4000-8000-000000000002'),
  null, 'an unknown language is ignored'
);

-- Nothing but advance changes access_state ----------------------------------

select throws_ok(
  format($$update identity.accounts set access_state = 'active' where account_id = %L$$, :'a_id'),
  'P0001', 'kv:invalid_transition', 'a direct update of access_state is refused'
);
insert into auth.users (id) values ('00000000-0000-4000-8000-000000000003');
select throws_ok(
  $$insert into identity.accounts (account_id, access_state)
    values ('00000000-0000-4000-8000-000000000003', 'active')
    on conflict (account_id) do update set access_state = 'active'$$,
  'P0001', 'kv:invalid_transition', 'an account cannot be written straight into active'
);

-- Transitions ---------------------------------------------------------------

select is(identity.advance(:'a_id', 'age_adult'), 'pending_invite',
  'age_adult in invite_only mode goes to pending_invite');
select is(identity.advance(:'a_id', 'invite_redeemed'), 'pending_rules',
  'invite_redeemed goes to pending_rules');

update kernel.config set value = '"approval"' where key = 'identity.signup_mode';
select tests.make_account() as id \gset b_
select is(identity.advance(:'b_id', 'age_adult'), 'pending_approval',
  'age_adult in approval mode goes to pending_approval');
select is(identity.advance(:'b_id', 'approved'), 'pending_rules',
  'approved goes to pending_rules');

update kernel.config set value = '"open"' where key = 'identity.signup_mode';
select tests.make_account() as id \gset c_
select is(identity.advance(:'c_id', 'age_adult'), 'pending_rules',
  'age_adult in open mode goes straight to pending_rules');
update kernel.config set value = '"invite_only"' where key = 'identity.signup_mode';

select tests.make_account() as id \gset m_
select is(identity.advance(:'m_id', 'age_minor'), 'age_ineligible', 'age_minor ends at age_ineligible');
select ok(
  (select purge_at between now() + interval '29 days' and now() + interval '31 days'
   from identity.accounts where account_id = :'m_id'),
  'an age_ineligible account is due for purge after the retention days'
);

-- rules_accepted needs the current rules to be accepted.
insert into identity.rules_versions (version, body_en) values (1, 'rules body one');
select throws_ok(
  format($$select identity.advance(%L, 'rules_accepted')$$, :'a_id'),
  'P0001', 'kv:rules_not_accepted', 'rules_accepted is refused before the rules are accepted'
);
insert into identity.rules_acceptances (account_id, version) values (:'a_id', 1);
select is(identity.advance(:'a_id', 'rules_accepted'), 'active', 'rules_accepted goes to active');
select is(
  (select count(*)::integer from kernel.domain_events
   where event_type = 'account.activated' and payload ->> 'account_id' = :'a_id'),
  1, 'activation emits account.activated with the account id'
);

select is(identity.advance(:'a_id', 'suspend'), 'suspended', 'suspend goes to suspended');
select is(identity.advance(:'a_id', 'reinstate'), 'active', 'reinstate goes back to active');
select is(
  (select count(*)::integer from kernel.domain_events where event_type = 'account.activated'),
  1, 'reinstating does not emit account.activated again'
);

select is(identity.advance(:'a_id', 'request_deletion'), 'deletion_pending',
  'request_deletion goes to deletion_pending');
select ok(
  (select purge_at between now() + interval '13 days' and now() + interval '15 days'
   from identity.accounts where account_id = :'a_id'),
  'a deletion request is due for purge after the grace days'
);
select is(identity.advance(:'a_id', 'cancel_deletion'), 'active',
  'cancel_deletion returns to the state before the request');
select is((select purge_at from identity.accounts where account_id = :'a_id'), null,
  'cancelling clears purge_at');
select is(
  (select array_agg(event_type order by id) from kernel.domain_events
   where event_type like 'account.deletion_%'),
  array['account.deletion_requested', 'account.deletion_cancelled'],
  'deletion request and cancel emit their events'
);

select identity.advance(:'a_id', 'suspend');
select identity.advance(:'a_id', 'request_deletion');
select is(identity.advance(:'a_id', 'cancel_deletion'), 'suspended',
  'a suspended account that cancels deletion is still suspended');
select identity.advance(:'a_id', 'reinstate');

select is(identity.advance(:'b_id', 'request_deletion'), 'deletion_pending',
  'a pending account can request deletion');
select is(identity.advance(:'b_id', 'cancel_deletion'), 'pending_rules',
  'and returns to its gate step when it cancels');

-- Refused transitions -------------------------------------------------------

create temp table refused (state_name text, account uuid, step text) on commit drop;
select tests.make_account() as id \gset p_
insert into refused values
  ('pending_age', :'p_id', 'invite_redeemed'),
  ('pending_age', :'p_id', 'approved'),
  ('pending_age', :'p_id', 'rules_accepted'),
  ('pending_age', :'p_id', 'suspend'),
  ('pending_age', :'p_id', 'reinstate'),
  ('pending_age', :'p_id', 'cancel_deletion'),
  ('pending_rules', :'c_id', 'age_adult'),
  ('pending_rules', :'c_id', 'invite_redeemed'),
  ('pending_rules', :'c_id', 'approved'),
  ('pending_rules', :'c_id', 'suspend'),
  ('active', :'a_id', 'age_adult'),
  ('active', :'a_id', 'age_minor'),
  ('active', :'a_id', 'rules_accepted'),
  ('active', :'a_id', 'reinstate'),
  ('active', :'a_id', 'cancel_deletion');

create function pg_temp.refusal(account uuid, step text) returns text language plpgsql as $$
begin
  perform identity.advance(account, step);
  return 'allowed';
exception when others then
  return sqlerrm;
end $$;

select is(
  (select array_agg(distinct pg_temp.refusal(account, step)) from refused),
  array['kv:invalid_transition'],
  'steps that do not apply to a state are refused'
);
select is(
  (select array_agg(access_state order by account_id) from identity.accounts
   where account_id in (:'p_id', :'c_id', :'a_id')),
  (select array_agg(s order by id) from (values (:'p_id'::uuid, 'pending_age'),
     (:'c_id'::uuid, 'pending_rules'), (:'a_id'::uuid, 'active')) v (id, s)),
  'refused steps leave the state as it was'
);

select is(
  (select array_agg(distinct pg_temp.refusal(:'m_id', s)) from unnest(array[
    'age_adult', 'age_minor', 'invite_redeemed', 'approved', 'rules_accepted',
    'suspend', 'reinstate', 'request_deletion', 'cancel_deletion']) s),
  array['kv:invalid_transition'],
  'age_ineligible is terminal: every step is refused'
);

select tests.make_account() as id \gset s_
select identity.advance(:'s_id', 'age_adult');
select identity.advance(:'s_id', 'invite_redeemed');
insert into identity.rules_acceptances (account_id, version) values (:'s_id', 1);
select identity.advance(:'s_id', 'rules_accepted');
select identity.advance(:'s_id', 'suspend');
select is(
  (select array_agg(distinct pg_temp.refusal(:'s_id', s)) from unnest(array[
    'age_adult', 'age_minor', 'invite_redeemed', 'approved', 'rules_accepted', 'suspend']) s),
  array['kv:invalid_transition'],
  'a suspended account can only be reinstated or request deletion'
);
select identity.advance(:'s_id', 'request_deletion');
select is(
  (select array_agg(distinct pg_temp.refusal(:'s_id', s)) from unnest(array[
    'age_adult', 'invite_redeemed', 'approved', 'rules_accepted', 'suspend', 'reinstate',
    'request_deletion']) s),
  array['kv:invalid_transition'],
  'a deletion_pending account can only cancel'
);

select throws_ok(
  format($$select identity.advance(%L, 'make_admin')$$, :'p_id'),
  'P0001', 'kv:invalid', 'an unknown step is refused'
);
select throws_ok(
  $$select identity.advance('00000000-0000-4000-8000-0000000000ff', 'age_adult')$$,
  'P0001', 'kv:not_found', 'an unknown account is refused'
);

-- Predicates ------------------------------------------------------------------

select ok(identity.can_participate(:'a_id'), 'an active account that accepted the rules can participate');
select is(identity.participation_problem(:'c_id'), 'not_active', 'a pending account is not_active');
select ok(not identity.can_participate(:'s_id'), 'a deletion_pending account cannot participate');
select ok(not identity.can_participate(:'m_id'), 'an age_ineligible account cannot participate');

insert into identity.rules_versions (version, body_en) values (2, 'rules body two');
select ok(not identity.can_participate(:'a_id'), 'a new rules version stops an active account');
select is(identity.participation_problem(:'a_id'), 'rules_not_accepted', 'with rules_not_accepted');
select throws_ok(
  format('select identity.require_participant(%L)', :'a_id'),
  'P0001', 'kv:rules_not_accepted', 'require_participant raises the problem code'
);
insert into identity.rules_acceptances (account_id, version) values (:'a_id', 2);
select ok(identity.can_participate(:'a_id'), 'accepting the new version restores participation');
select is(
  (select access_state from identity.accounts where account_id = :'a_id'), 'active',
  'a new rules version does not change the access state'
);

insert into identity.roles (account_id, role) values (:'b_id', 'moderator');
select ok(identity.has_role(:'b_id', 'moderator'), 'has_role finds a granted role');
select ok(not identity.has_role(:'b_id', 'admin'), 'has_role is false for a role not granted');

-- What an account can see and call --------------------------------------------

insert into identity.active_days (account_id, day) values (:'a_id', current_date - 3);
select tests.set_member(:'a_id');
select is(api.touch_active_day(), true, 'the first touch of the day records it');
select is(api.touch_active_day(), false, 'a second touch the same day does not');
select tests.reset_role();
select is(identity.active_days(:'a_id'), 2, 'active_days counts distinct days');

select tests.set_member(:'b_id');
select is(
  (select row(state, rules_version_due)::text from api.get_gate()),
  '(pending_rules,2)', 'get_gate shows a pending account its step and the rules due'
);
select is((select count(*)::integer from identity.accounts), 1, 'an account reads only its own account row');
select is((select count(*)::integer from identity.roles), 1, 'an account reads only its own roles');
select is((select count(*)::integer from identity.rules_versions), 2, 'a pending account can read the rules');
select throws_ok(
  format($$update identity.accounts set ui_language = 'fr' where account_id = %L$$, :'b_id'),
  '42501', null, 'an account cannot write its row directly'
);
select throws_ok(
  format('insert into identity.rules_acceptances (account_id, version) values (%L, 2)', :'b_id'),
  '42501', null, 'an account cannot write acceptances directly'
);
select throws_ok(
  format($$select identity.advance(%L, 'approved')$$, :'b_id'),
  '42501', null, 'an account cannot call advance'
);
select tests.reset_role();

select tests.set_member(:'a_id');
select is(
  (select row(state, rules_version_due)::text from api.get_gate()),
  '(active,)', 'get_gate shows an active account with nothing due'
);
select tests.reset_role();

select tests.set_member(:'m_id');
select throws_ok('select api.touch_active_day()', 'P0001', 'kv:forbidden',
  'an age_ineligible account cannot record active days');
select tests.reset_role();

select tests.set_anon();
select throws_ok('select * from api.get_gate()', '42501', null, 'anon cannot call get_gate');
select throws_ok('select count(*) from identity.accounts', '42501', null, 'anon cannot read accounts');
select tests.reset_role();

select is(
  (select array_agg(id order by sort) from identity.sign_in_methods where enabled),
  array['google', 'apple', 'email'], 'sign-in methods are seeded as data'
);

select * from finish();
rollback;

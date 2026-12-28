-- K31: reading, accepting and publishing the community rules.
begin;
select plan(24);

update kernel.config set value = '"open"' where key = 'identity.signup_mode';

-- Runs an api call (or any statement) as an account and returns its value or its error text.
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

-- An account that has passed the age step (open mode: at the rules step).
create function pg_temp.at_rules() returns uuid
language plpgsql as $$
declare
  id uuid := tests.make_account();
begin
  perform identity.advance(id, 'age_adult');
  return id;
end $$;

-- Version 1 ---------------------------------------------------------------------

-- The versions here are numbered from 1: the community's own text (0151, 0152) has its own test.
delete from identity.rules_versions where version > 1;

select ok(
  (select body_en <> '' and body_fr is null and body_lou is null
   from identity.rules_versions where version = 1),
  'version 1 is published with an English body only');

select pg_temp.at_rules() as id \gset new_
select is(
  pg_temp.as_account(:'new_id', $$select row(version, body_lang, accepted)::text from api.get_rules('en')$$),
  '(1,en,f)', 'an account at the rules step reads version 1, not yet accepted');
select is(
  pg_temp.as_account(:'new_id', $$select row(version, body_lang)::text from api.get_rules('fr')$$),
  '(1,en)', 'with no body in the chosen language, the English body comes back');
select is(
  pg_temp.as_account(:'new_id', $$select body from api.get_rules('lou')$$),
  (select body_en from identity.rules_versions where version = 1),
  'that body is the English text');
select is(
  pg_temp.as_account(:'new_id', $$select version from api.get_rules('de')$$),
  'kv:invalid', 'an unknown language is refused');

-- Accepting --------------------------------------------------------------------------

select is(
  pg_temp.as_account(:'new_id', 'select api.accept_rules(2)'),
  'kv:rules_outdated', 'accepting a version that is not current is refused');
select tests.make_account() as id \gset early_
select is(
  pg_temp.as_account(:'early_id', 'select api.accept_rules(1)'),
  'kv:invalid_transition', 'an account still at the age step cannot accept yet');
select is(
  pg_temp.as_account(:'new_id', 'select api.accept_rules(1)'),
  'active', 'accepting the current version makes the account active');
select ok(identity.can_participate(:'new_id'), 'and it can take part');
select is(
  (select count(*)::integer from identity.rules_acceptances where account_id = :'new_id' and version = 1),
  1, 'the acceptance is recorded with its version');
select is(
  pg_temp.as_account(:'new_id', 'select accepted from api.get_rules()'),
  'true', 'the rules now read as accepted');
select is(
  pg_temp.as_account(:'new_id', 'select api.accept_rules(1)'),
  'active', 'accepting again changes nothing');
select is(
  (select count(*)::integer from kernel.domain_events
   where event_type = 'rules.accepted' and payload ->> 'account_id' = :'new_id'),
  1, 'rules.accepted is emitted once');

-- Members cannot change acceptances.
select is(
  array[
    pg_temp.as_account(:'new_id', format(
      'insert into identity.rules_acceptances (account_id, version) values (%L, 1) returning version', :'early_id')),
    pg_temp.as_account(:'new_id', format(
      $$update identity.rules_acceptances set accepted_at = now() where account_id = %L returning version$$, :'new_id')),
    pg_temp.as_account(:'new_id', format(
      'delete from identity.rules_acceptances where account_id = %L returning version', :'new_id'))
  ],
  array[
    'permission denied for table rules_acceptances',
    'permission denied for table rules_acceptances',
    'permission denied for table rules_acceptances'
  ],
  'a member cannot add, change or delete acceptance rows');

-- Publishing ---------------------------------------------------------------------------

select tests.make_member() as id \gset admin_
insert into identity.roles (account_id, role) values (:'admin_id', 'admin');

select is(
  pg_temp.as_account(:'new_id', $$select api.publish_rules('body')$$),
  'kv:forbidden', 'a member who is not an admin cannot publish rules');
select ok(
  not has_function_privilege('anon', 'api.publish_rules(text,text,text)', 'execute'),
  'a visitor cannot either');
select is(
  pg_temp.as_account(:'admin_id', $$select api.publish_rules('   ')$$),
  'kv:invalid', 'an empty English body is refused');
select is(
  pg_temp.as_account(:'admin_id', $$select api.publish_rules('english body two', 'fr placeholder two', '')$$),
  '2', 'an admin publishes version 2');
select ok(
  exists (select from kernel.domain_events
          where event_type = 'rules.published' and (payload ->> 'version')::integer = 2),
  'rules.published is emitted');

-- After a new version ----------------------------------------------------------------

select is(
  identity.participation_problem(:'new_id'), 'rules_not_accepted',
  'an active member cannot take part until they accept version 2');
select is(
  pg_temp.as_account(:'new_id', 'select row(state, rules_version_due)::text from api.get_gate()'),
  '(active,2)', 'the gate shows the member as active with version 2 due');
select is(
  pg_temp.as_account(:'new_id', $$select row(version, body, body_lang, accepted)::text from api.get_rules('fr')$$),
  '(2,"fr placeholder two",fr,f)', 'reading still works, in the chosen language when that body exists');
select is(
  array[pg_temp.as_account(:'new_id', 'select api.accept_rules(1)'),
        pg_temp.as_account(:'new_id', 'select api.accept_rules(2)')],
  array['kv:rules_outdated', 'active'],
  'the old version can no longer be accepted, the new one can');
select ok(identity.can_participate(:'new_id'), 'and the member can take part again');

select * from finish();
rollback;

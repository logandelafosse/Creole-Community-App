-- 0151 and 0152: the community's rules are version 3, in place of the placeholder text.
begin;
select plan(8);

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

select is(identity.current_rules_version(), 3, 'the community''s rules are the current version');
select is(
  (select row(body_fr, body_lou, published_by)::text from identity.rules_versions where version = 3),
  '(,,)', 'in English only, from no account');

-- Someone at the rules step of sign-up (open mode: right after the age step).
update kernel.config set value = '"open"' where key = 'identity.signup_mode';
select tests.make_account() as id \gset new_
select identity.advance(:'new_id', 'age_adult');
-- The md5s of the approved texts, line breaks included.
select is(
  pg_temp.as_account(:'new_id', $$select md5(body) from api.get_rules('en')$$),
  'f35ba946964e5b58d0eb35ffeb3945e3', 'the rules step shows the whole approved text');
select is(
  (select md5(body_en) from identity.rules_versions where version = 2),
  '062d9ce6d8fd03fdae4da4205e955653', 'and version 2 stays as it was published');
select ok(
  pg_temp.as_account(:'new_id', $$select body from api.get_rules('lou')$$) !~* 'placeholder',
  'and no placeholder text in any language');
select is(
  pg_temp.as_account(:'new_id', 'select api.accept_rules(3)'),
  'active', 'accepting them lets the person in');

-- A member who accepted the version before.
select tests.make_member() as id \gset old_
delete from identity.rules_acceptances where account_id = :'old_id';
insert into identity.rules_acceptances (account_id, version) values (:'old_id', 2);
select is(
  pg_temp.as_account(:'old_id', 'select row(state, rules_version_due)::text from api.get_gate()'),
  '(active,3)', 'a member who accepted version 2 is asked again');
select is(
  pg_temp.as_account(:'old_id', 'select api.accept_rules(3)'),
  'active', 'and accepts version 3');

select * from finish();
rollback;

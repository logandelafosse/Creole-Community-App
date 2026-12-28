-- 0151: the community's rules are version 2, in place of the placeholder text.
begin;
select plan(7);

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

select is(identity.current_rules_version(), 2, 'the community''s rules are the current version');
select is(
  (select row(body_fr, body_lou, published_by)::text from identity.rules_versions where version = 2),
  '(,,)', 'in English only, from no account');

-- Someone at the rules step of sign-up (open mode: right after the age step).
update kernel.config set value = '"open"' where key = 'identity.signup_mode';
select tests.make_account() as id \gset new_
select identity.advance(:'new_id', 'age_adult');
-- The md5 of the approved text, line breaks included.
select is(
  pg_temp.as_account(:'new_id', $$select md5(body) from api.get_rules('en')$$),
  '062d9ce6d8fd03fdae4da4205e955653', 'the rules step shows the whole approved text');
select ok(
  pg_temp.as_account(:'new_id', $$select body from api.get_rules('lou')$$) !~* 'placeholder',
  'and no placeholder text in any language');
select is(
  pg_temp.as_account(:'new_id', 'select api.accept_rules(2)'),
  'active', 'accepting them lets the person in');

-- A member who accepted the placeholder text.
select tests.make_member() as id \gset old_
delete from identity.rules_acceptances where account_id = :'old_id';
insert into identity.rules_acceptances (account_id, version) values (:'old_id', 1);
select is(
  pg_temp.as_account(:'old_id', 'select row(state, rules_version_due)::text from api.get_gate()'),
  '(active,2)', 'a member who accepted version 1 is asked again');
select is(
  pg_temp.as_account(:'old_id', 'select api.accept_rules(2)'),
  'active', 'and accepts version 2');

select * from finish();
rollback;

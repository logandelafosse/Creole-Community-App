-- K32: the saved UI language and the gate that reports it.
begin;
select plan(8);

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

select tests.make_account() as id \gset new_
select is(
  pg_temp.as_account(:'new_id', 'select row(state, ui_language)::text from api.get_gate()'),
  '(pending_age,)', 'a new account has no saved language');
select is(
  pg_temp.as_account(:'new_id', $$select api.save_ui_language('lou')::text$$),
  '', 'an account at the first gate step can save its language');
select is(
  pg_temp.as_account(:'new_id', 'select ui_language from api.get_gate()'),
  'lou', 'and the gate reports it, so another phone can restore it');
select is(
  pg_temp.as_account(:'new_id', $$select api.save_ui_language('de')::text$$),
  'kv:invalid', 'an unknown language is refused');
select is(
  pg_temp.as_account(:'new_id', format(
    $$update identity.accounts set ui_language = 'fr' where account_id = %L returning ui_language$$, :'new_id')),
  'permission denied for table accounts', 'the account row cannot be written directly');

select pg_temp.as_account(:'new_id', $$select api.save_ui_language('lou')::text$$);
select pg_temp.as_account(:'new_id', $$select api.save_ui_language('en')::text$$);
select is(
  (select array_agg(payload ->> 'ui_language' order by id) from kernel.domain_events
   where event_type = 'account.ui_language_saved' and payload ->> 'account_id' = :'new_id'),
  array['lou', 'en'], 'an event is emitted only when the language changes');

select tests.make_account() as id \gset minor_
select identity.advance(:'minor_id', 'age_minor');
select is(
  pg_temp.as_account(:'minor_id', $$select api.save_ui_language('en')::text$$),
  'kv:forbidden', 'an age_ineligible account cannot save a language');
select ok(
  not has_function_privilege('anon', 'api.save_ui_language(text)', 'execute'),
  'a visitor cannot call it');

select * from finish();
rollback;

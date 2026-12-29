-- K32: the saved UI language and the gate that reports it.
begin;
select plan(8);

select tests.make_account() as id \gset new_
select is(
  tests.as_account(:'new_id', 'select row(state, ui_language)::text from api.get_gate()'),
  '(pending_age,)', 'a new account has no saved language');
select is(
  tests.as_account(:'new_id', $$select api.save_ui_language('lou')::text$$),
  '', 'an account at the first gate step can save its language');
select is(
  tests.as_account(:'new_id', 'select ui_language from api.get_gate()'),
  'lou', 'and the gate reports it, so another phone can restore it');
select is(
  tests.as_account(:'new_id', $$select api.save_ui_language('de')::text$$),
  'kv:invalid', 'an unknown language is refused');
select is(
  tests.as_account(:'new_id', format(
    $$update identity.accounts set ui_language = 'fr' where account_id = %L returning ui_language$$, :'new_id')),
  'permission denied for table accounts', 'the account row cannot be written directly');

select tests.as_account(:'new_id', $$select api.save_ui_language('lou')::text$$);
select tests.as_account(:'new_id', $$select api.save_ui_language('en')::text$$);
select is(
  tests.as_account(:'new_id', 'select ui_language from api.get_gate()'),
  'en', 'and the last one saved stays');

select tests.make_account() as id \gset minor_
select identity.advance(:'minor_id', 'age_minor');
select is(
  tests.as_account(:'minor_id', $$select api.save_ui_language('en')::text$$),
  'kv:forbidden', 'an age_ineligible account cannot save a language');
select ok(
  not has_function_privilege('anon', 'api.save_ui_language(text)', 'execute'),
  'a visitor cannot call it');

select * from finish();
rollback;

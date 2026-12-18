-- Spanish as a fourth UI language: saved, reported by the gate, kept from
-- sign-up, and the rules come back in English (no Spanish body exists).
begin;
select plan(7);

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
  pg_temp.as_account(:'new_id', $$select api.save_ui_language('es')::text$$),
  '', 'an account can save Spanish');
select is(
  pg_temp.as_account(:'new_id', 'select ui_language from api.get_gate()'),
  'es', 'and the gate reports it');
select is(
  pg_temp.as_account(:'new_id', $$select api.save_ui_language('de')::text$$),
  'kv:invalid', 'an unknown language is still refused');

select identity.advance(:'new_id', 'age_adult');
select is(
  pg_temp.as_account(:'new_id', $$select row(version, body_lang)::text from api.get_rules('es')$$),
  (select format('(%s,en)', identity.current_rules_version())),
  'the rules in Spanish come back in English');
select is(
  pg_temp.as_account(:'new_id', $$select body from api.get_rules('es')$$),
  (select body_en from identity.rules_versions where version = identity.current_rules_version()),
  'with the English body');

insert into auth.users (id, email, raw_user_meta_data)
values ('00000000-0000-4000-8000-000000000e51', 'es-signup@example.test',
        '{"ui_language": "es"}'::jsonb);
select is(
  (select ui_language from identity.accounts
   where account_id = '00000000-0000-4000-8000-000000000e51'),
  'es', 'Spanish chosen before sign-up is kept on the new account');

select throws_ok(
  $$update identity.accounts set ui_language = 'de'
    where account_id = '00000000-0000-4000-8000-000000000e51'$$,
  '23514', null, 'the column still refuses an unknown language');

select * from finish();
rollback;

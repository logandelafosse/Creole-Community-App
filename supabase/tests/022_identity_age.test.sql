-- K29: the age gate decides on the server and keeps only the result.
begin;
select plan(16);

update kernel.config set value = '"invite_only"' where key = 'identity.signup_mode';

-- This month and year in the community's time zone, and the dates around 18.
select extract(year from d)::integer as y, extract(month from d)::integer as m,
       extract(year from d - interval '18 years')::integer as y18,
       extract(month from d - interval '18 years')::integer as m18,
       extract(year from d - interval '18 years' + interval '1 month')::integer as y17,
       extract(month from d - interval '18 years' + interval '1 month')::integer as m17,
       extract(year from d + interval '1 month')::integer as ynext,
       extract(month from d + interval '1 month')::integer as mnext
from (select date_trunc('month', now() at time zone 'America/Chicago')::date as d) t \gset

create function pg_temp.check_age(account uuid, by integer, bm integer, sig text) returns text
language plpgsql as $$
begin
  perform tests.set_member(account);
  return api.submit_age_check(by, bm, sig);
exception when others then
  return sqlerrm;
end $$;

-- An adult date with no store signal.
select tests.make_account() as id \gset a_
select is(pg_temp.check_age(:'a_id', 1990, 6, 'unknown'), 'pending_invite',
  'an adult goes on to the invite step in invite-only mode');
select tests.reset_role();
select is(
  (select array[access_state, age_method] from identity.accounts where account_id = :'a_id'),
  array['pending_invite', 'self_declared'], 'the result and the method are stored');
select ok(
  (select age_checked_at is not null from identity.accounts where account_id = :'a_id'),
  'the time of the check is stored');
select is(
  (select count(*)::integer from information_schema.columns
   where table_schema = 'identity' and column_name like '%birth%'),
  0, 'no identity table has a birth column');

-- The month of the 18th birthday counts; the month after it does not.
select tests.make_account() as id \gset b_
select is(pg_temp.check_age(:'b_id', :y18, :m18, 'unknown'), 'pending_invite',
  'turning 18 this month counts as 18');
select tests.reset_role();
select tests.make_account() as id \gset c_
select is(pg_temp.check_age(:'c_id', :y17, :m17, 'unknown'), 'age_ineligible',
  'turning 18 next month does not');
select tests.reset_role();
select ok(
  (select purge_at > now() from identity.accounts where account_id = :'c_id'),
  'an ineligible account is set to be purged');

-- A store signal that says minor wins over an adult date.
select tests.make_account() as id \gset d_
select is(pg_temp.check_age(:'d_id', 1980, 1, 'minor'), 'age_ineligible',
  'a minor store signal overrides an adult date');
select tests.reset_role();
select is((select age_method from identity.accounts where account_id = :'d_id'), 'store_signal',
  'the store signal is named as the method');

-- No second try.
select is(pg_temp.check_age(:'c_id', 1980, 1, 'adult'), 'kv:invalid_transition',
  'an ineligible account cannot check again');
select tests.reset_role();

-- Bad input.
select tests.make_account() as id \gset e_
select is(
  array[pg_temp.check_age(:'e_id', 1990, 13, 'unknown'),
        pg_temp.check_age(:'e_id', :ynext, :mnext, 'unknown'),
        pg_temp.check_age(:'e_id', 1990, 1, 'maybe'),
        pg_temp.check_age(:'e_id', null, 1, 'unknown')],
  array['kv:invalid', 'kv:invalid', 'kv:invalid', 'kv:invalid'],
  'a bad month, a future date, an unknown signal and a missing year are refused');
select tests.reset_role();

-- Open sign-up goes straight to the rules.
update kernel.config set value = '"open"' where key = 'identity.signup_mode';
select tests.make_account() as id \gset f_
select is(pg_temp.check_age(:'f_id', 1990, 1, 'adult'), 'pending_rules',
  'in open mode an adult goes to the rules step');
select tests.reset_role();
update kernel.config set value = '"invite_only"' where key = 'identity.signup_mode';

select ok(
  not has_function_privilege('anon', 'api.submit_age_check(integer,integer,text)', 'execute'),
  'a visitor cannot submit an age check');

-- An ineligible account can call nothing in the api except reading its gate
-- (to show the closing screen), the sign-in methods and the feedback settings
-- (both public anyway).
-- Every other api function is called with null arguments and must refuse.
create function pg_temp.open_to_caller(allowed text[]) returns text[]
language plpgsql as $$
declare
  r record;
  args text;
  opened text[] := '{}';
begin
  for r in
    select p.proname, p.proargtypes::oid[] as types, p.oid::regprocedure::text as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api' and p.prokind = 'f' and not (p.proname = any (allowed))
  loop
    select coalesce(string_agg(format('null::%s', format_type(a.t, null)), ', ' order by a.i), '')
    into args
    from unnest(r.types) with ordinality as a(t, i);
    begin
      execute format('select api.%I(%s)', r.proname, args);
      opened := opened || r.sig;
    exception when others then
      null;
    end;
  end loop;
  return opened;
end $$;

-- New functions start closed (0085); these helpers also run under switched roles.
grant execute on all functions in schema pg_temp to public;

select tests.set_member(:'c_id');
select is(pg_temp.open_to_caller(array['get_gate', 'list_sign_in_methods', 'feedback_settings']),
  '{}'::text[],
  'an ineligible account is refused by every other api function');
select tests.reset_role();
select tests.make_member() as id \gset g_
select tests.set_member(:'g_id');
select ok('api.touch_active_day()' = any (pg_temp.open_to_caller(array['get_gate', 'list_sign_in_methods'])),
  'the probe does reach functions: an active member gets through touch_active_day');
select tests.reset_role();
select tests.set_member(:'c_id');
select is((select state from api.get_gate()), 'age_ineligible',
  'an ineligible account can still read its gate to see the closing screen');
select tests.reset_role();

select * from finish();
rollback;

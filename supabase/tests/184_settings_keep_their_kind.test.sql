-- 0157: a setting takes only a value of its own kind, and a time zone only a real one.
begin;
select plan(20);

create function pg_temp.set_to(key text, value jsonb) returns text
language plpgsql as $$
declare detail text;
begin
  update kernel.config c set value = set_to.value where c.key = set_to.key;
  return 'ok';
exception when others then
  get stacked diagnostics detail = pg_exception_detail;
  return sqlerrm || ': ' || detail;
end $$;

-- Time zones ---------------------------------------------------------------------------------

select is(pg_temp.set_to('identity.day_time_zone', '"America/New_York"'), 'ok', 'a real time zone is taken');
select is(kernel.config('identity.day_time_zone'), '"America/New_York"'::jsonb, 'and kept');
select is(pg_temp.set_to('identity.day_time_zone', '"America/Chicgo"'),
  'kv:invalid: identity.day_time_zone needs the name of a time zone, such as "America/Chicago", and not "America/Chicgo"',
  'a misspelt time zone is refused, and the detail says why');
select is(kernel.config('identity.day_time_zone'), '"America/New_York"'::jsonb,
  'a refused change leaves the setting as it was');
select lives_ok('select ops.prune_tick()', 'and the daily clean-up still runs');
select is(pg_temp.set_to('identity.day_time_zone', '""'),
  'kv:invalid: identity.day_time_zone needs the name of a time zone, such as "America/Chicago", and not ""',
  'an empty time zone is refused');
select is(pg_temp.set_to('identity.day_time_zone', 'null'),
  'kv:invalid: identity.day_time_zone needs the name of a time zone, such as "America/Chicago", and not null',
  'a time zone is never unset');
select is(pg_temp.set_to('identity.day_time_zone', '-6'),
  'kv:invalid: identity.day_time_zone holds a string, and the new value is a number',
  'a time zone that is not text is refused');

-- New rows, and the names the rule goes by.
select throws_ok($$insert into kernel.config (key, value) values ('test.time_zone', '"Nowhere"')$$,
  'P0001', 'kv:invalid', 'a new time zone setting is checked too');
select throws_ok($$insert into kernel.config (key, value) values ('test.time_zone', '5')$$,
  'P0001', 'kv:invalid', 'and has to be text');
select lives_ok($$insert into kernel.config (key, value) values ('test.time_zone', '"UTC"')$$,
  'a new setting with a real time zone is taken');
select is_empty(
  $$select distinct p.oid::regprocedure::text, m[1]
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
      regexp_matches(p.prosrc, 'config_text\(\s*''([a-z0-9_.]+)''', 'g') m
    where n.nspname not like 'pg\_%' and n.nspname not in ('information_schema', 'tests')
      and p.prosrc ~* 'at time zone' and m[1] !~ 'time_?zone$'$$,
  'a text setting read by a function that works with time zones is named so that the rule sees it');

-- The kind of value --------------------------------------------------------------------------

select is(pg_temp.set_to('content.max_photos', '6'), 'ok', 'a number becomes another number');
select is(pg_temp.set_to('content.max_photos', '"6"'),
  'kv:invalid: content.max_photos holds a number, and the new value is a string',
  'a number does not become text');
select is(pg_temp.set_to('content.max_photos', 'null'),
  'kv:invalid: content.max_photos holds a number, and the new value is a null',
  'a number is never unset');
select is(pg_temp.set_to('identity.signup_mode', 'true'),
  'kv:invalid: identity.signup_mode holds a string, and the new value is a boolean',
  'text does not become a switch');
select is(pg_temp.set_to('sources.subscribe_url', '"https://example.com/subscribe"'), 'ok',
  'the subscribe link waits as null and takes its address');
select is(pg_temp.set_to('sources.subscribe_url', 'null'), 'ok', 'and can be taken away again');
select is(pg_temp.set_to('sources.subscribe_url', '5'),
  'kv:invalid: sources.subscribe_url holds a null, and the new value is a number',
  'but takes only text');
select lives_ok($$insert into kernel.config (key, value) values ('test.limit', '5')$$,
  'a new setting is taken');

select * from finish();
rollback;

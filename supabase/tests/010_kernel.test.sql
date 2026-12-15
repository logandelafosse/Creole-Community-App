-- K17: kernel schema, outbox, config and search helpers.
begin;
select plan(19);

select has_schema('api');
select has_schema('kernel');
select has_extension('unaccent');
select has_extension('pg_trgm');
select ok(
  current_setting('kv.local_shim', true) = 'on'
    or (select count(*) = 2 from pg_extension where extname in ('pg_cron', 'pg_net')),
  'pg_cron and pg_net are installed'
);

select ok(relrowsecurity, format('RLS is on for kernel.%s', relname))
from pg_class
where relnamespace = 'kernel'::regnamespace and relname in ('domain_events', 'config')
order by relname;

-- emit writes in the caller's transaction; a rollback removes it.
savepoint before_emit;
select kernel.emit('test.happened', '{"id": 1}');
select is(
  (select count(*)::int from kernel.domain_events where event_type = 'test.happened'),
  1,
  'emit writes a row'
);
rollback to savepoint before_emit;
select is(
  (select count(*)::int from kernel.domain_events where event_type = 'test.happened'),
  0,
  'a rollback removes the event'
);
select throws_ok(
  $$select kernel.emit('Not An Event', '{}')$$,
  '23514', null, 'emit rejects a malformed event type'
);

-- config
insert into kernel.config (key, value) values ('test.limit', '5');
select is(kernel.config('test.limit'), '5'::jsonb, 'config returns the value for a key');
select is(kernel.config('test.missing'), null, 'config returns null for a missing key');
select throws_ok(
  $$insert into kernel.config (key, value) values ('nonamespace', '1')$$,
  '23514', null, 'config keys need a namespace'
);

-- normalize and trigram search
select is(kernel.normalize('  Café   RÉSUMÉ '), 'cafe resume', 'normalize strips accents, case and extra spaces');
create temp table search_sample (name text);
insert into search_sample values ('Kréyòl'), ('Gumbo');
create index on search_sample using gin (kernel.normalize(name) extensions.gin_trgm_ops);
select is(
  (select name from search_sample where kernel.normalize(name) like '%' || kernel.normalize('kreyol') || '%'),
  'Kréyòl',
  'searching kreyol finds Kréyòl'
);

-- anon and authenticated can't touch kernel directly
select tests.set_anon();
select throws_ok($$select * from kernel.domain_events$$, '42501', null, 'anon cannot read domain_events');
select throws_ok($$select kernel.emit('test.happened', '{}')$$, '42501', null, 'anon cannot call emit');
select tests.reset_role();

select tests.set_member(tests.make_account());
select throws_ok($$select * from kernel.config$$, '42501', null, 'authenticated cannot read config');
select throws_ok(
  $$insert into kernel.domain_events (event_type) values ('test.happened')$$,
  '42501', null, 'authenticated cannot write domain_events'
);
select tests.reset_role();

select * from finish();
rollback;

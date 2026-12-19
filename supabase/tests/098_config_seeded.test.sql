-- K99: every kernel.config key that SQL reads by name has a row after the
-- migrations, so a fresh database runs on its seeded values, not on code
-- fallbacks. Reads are kernel.config(key), kernel.config_int(key, fallback)
-- and identity.config_text(key, fallback); a key built by concatenation
-- ('moderation.limit_' || ...) is a prefix, and some row must start with it.
begin;
select plan(6);

create temp table config_reads as
select distinct m[1] as key, coalesce(m[2], '') <> '' as is_prefix
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace,
  regexp_matches(p.prosrc,
    '(?:kernel\.config|kernel\.config_int|identity\.config_text)\(\s*''([a-z_]+\.[a-z0-9_]*)''(\s*\|\|)?',
    'g') m
where n.nspname not like 'pg\_%' and n.nspname not in ('information_schema', 'tests');

-- The read functions are the three the scan looks for.
select is(
  (select string_agg(n.nspname || '.' || p.proname, ',' order by n.nspname, p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where p.proname ~ '^config(_[a-z]+)?$'
     and n.nspname not like 'pg\_%' and n.nspname not in ('information_schema', 'tests')),
  'identity.config_text,kernel.config,kernel.config_int',
  'config is read through kernel.config, kernel.config_int and identity.config_text');

select cmp_ok((select count(*) from config_reads where not is_prefix)::integer, '>=', 40,
  'the scan finds the config reads');

select is_empty(
  $$select key from config_reads
    where not is_prefix and key not in (select c.key from kernel.config c)$$,
  'every config key read by name has a row');

select is_empty(
  $$select r.key from config_reads r
    where r.is_prefix
      and not exists (select from kernel.config c where starts_with(c.key, r.key))$$,
  'every config key prefix read has rows');

-- K74: no subscribe link yet; the row is a JSON null, so the link stays null.
select is(kernel.config('sources.subscribe_url'), 'null'::jsonb,
  'the subscribe link row holds a placeholder null');
select is(kernel.config('sources.subscribe_url') #>> '{}', null,
  'a null subscribe link reads as no link');

select * from finish();
rollback;

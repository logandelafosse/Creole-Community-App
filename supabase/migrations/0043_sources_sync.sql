-- 0043 sources sync (K75): each minute pg_cron's sources.sync_tick() posts every rss
-- source due by sources.sync_interval_minutes to sync-sources, which calls
-- api.sync_source once (service only): it ingests the items and sets last_ok_at, or
-- keeps a failed fetch's code in last_error until the next due run.
-- Placeholders until K74: the interval (30) and the feed URL [verify].

insert into kernel.config (key, value) values
  ('sources.sync_interval_minutes', '30'),
  ('sources.fetch_timeout_ms', '15000'),
  ('sources.feed_max_bytes', '2000000')
on conflict (key) do nothing;

update sources.sources
set config = config || '{"feed_url": "https://example.com/jou-jordi/feed.xml"}'
where source_key = 'jou_jordi' and not config ? 'feed_url';

insert into sources.sync_state (source_key)
select s.source_key from sources.sources s
on conflict (source_key) do nothing;

-- Sources whose feed is due, 30 seconds early so a tick each minute doesn't drift.
create function sources.due_sources()
returns table (source_key text, feed_url text, last_run_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select s.source_key, s.config ->> 'feed_url', st.last_run_at
  from sources.sources s
  left join sources.sync_state st on st.source_key = s.source_key
  where s.kind = 'rss'
    and coalesce(s.config ->> 'feed_url', '') ~ '^https?://\S+$'
    and (st.last_run_at is null
         or st.last_run_at <= now() + interval '30 seconds' - make_interval(
              mins => greatest(1, kernel.config_int('sources.sync_interval_minutes', 30))))
  order by s.source_key
$$;

-- Ingests a parsed feed, or records a failed one by its code ('fetch:timeout').
create function sources.record_sync(source_key text, items jsonb, error text)
returns table (ingested integer, updated integer, unchanged integer, skipped integer)
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select from sources.sources s where s.source_key = record_sync.source_key) then
    raise exception 'kv:not_found';
  end if;
  ingested := 0; updated := 0; unchanged := 0; skipped := 0;
  if record_sync.error is not null then
    insert into sources.sync_state as st (source_key, last_run_at, last_error)
    values (record_sync.source_key, now(), left(record_sync.error, 2000))
    on conflict on constraint sync_state_pkey do update
    set last_run_at = now(), last_error = excluded.last_error;
  else
    select i.ingested, i.updated, i.unchanged, i.skipped
    into ingested, updated, unchanged, skipped
    from sources.ingest_articles(record_sync.source_key, record_sync.items) i;
    insert into sources.sync_state as st (source_key, last_run_at, last_ok_at, last_error)
    values (record_sync.source_key, now(), now(), null)
    on conflict on constraint sync_state_pkey do update
    set last_run_at = now(), last_ok_at = now(), last_error = null;
  end if;
  return next;
end
$$;

-- What the tick posts to sync-sources for one source: key, feed, limits, sections.
create function sources.sync_request(source_key text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('source_key', s.source_key, 'feed_url', s.config ->> 'feed_url',
    'timeout_ms', kernel.config_int('sources.fetch_timeout_ms', 15000),
    'max_bytes', kernel.config_int('sources.feed_max_bytes', 2000000),
    'sections', coalesce(s.config -> 'sections', '{}'))
  from sources.sources s where s.source_key = sync_request.source_key
$$;

-- Posts every due source to sync-sources; null until Vault secrets and pg_net exist.
create function sources.sync_tick()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  base_url text;
  secret text;
  due record;
  n integer := 0;
begin
  if to_regclass('vault.decrypted_secrets') is null or not exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'net' and p.proname = 'http_post'
  ) then
    return null;
  end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into base_url using 'kv_functions_url';
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into secret using 'kv_cron_secret';
  if base_url is null or secret is null then
    return null;
  end if;

  for due in select * from sources.due_sources() loop
    insert into sources.sync_state (source_key) values (due.source_key)
    on conflict (source_key) do nothing;
    -- Claim the run; a tick that overlaps this one finds it taken.
    update sources.sync_state st set last_run_at = now()
    where st.source_key = due.source_key
      and st.last_run_at is not distinct from due.last_run_at;
    if not found then
      continue;
    end if;
    perform net.http_post(
      url := rtrim(base_url, '/') || '/sync-sources',
      body := sources.sync_request(due.source_key),
      headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
      timeout_milliseconds := 60000
    );
    n := n + 1;
  end loop;
  return n;
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-sources-sync', '* * * * *', 'select sources.sync_tick()');
  end if;
end
$$;

revoke execute on function
  sources.due_sources(), sources.record_sync(text, jsonb, text), sources.sync_tick(),
  sources.sync_request(text)
from public, anon, authenticated;
grant execute on function
  sources.due_sources(), sources.record_sync(text, jsonb, text), sources.sync_tick(),
  sources.sync_request(text)
to service_role;

-- api: server only, for sync-sources ---------------------------------------------------

create function api.sync_source(source_key text, items jsonb, error text default null)
returns table (ingested integer, updated integer, unchanged integer, skipped integer)
language sql
set search_path = ''
as $$ select * from sources.record_sync(sync_source.source_key, sync_source.items, sync_source.error) $$;

revoke execute on function api.sync_source(text, jsonb, text) from public, anon, authenticated;
grant execute on function api.sync_source(text, jsonb, text) to service_role;

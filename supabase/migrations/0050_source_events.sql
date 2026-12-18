-- 0050 source events (K86): a source whose config names an events_url (an
-- iCalendar feed) has its events imported by sync-sources after its RSS feed.
-- * sources.sync_request also sends events_url and events_time_zone (the zone
--   of floating and UTC times) when the config has them.
-- * api.sync_events (service only) calls events.upsert_external once per event,
--   as the source's page and in its content language: a new event is announced
--   by one post from the page, a changed one is updated in place, an unchanged
--   one is left alone. An event that is already over is not imported, so a
--   first sync doesn't announce the past. An event the database refuses
--   (kv:invalid) is counted as skipped and the rest go in.
-- * The outcome is kept apart from the feed's in sources.sync_state:
--   events_ok_at, or the failed fetch's code in events_error ('fetch:timeout').
-- Placeholders until K74: the events feed URL and its zone [verify].

alter table sources.sync_state
  add column events_ok_at timestamptz,
  add column events_error text check (length(events_error) <= 2000);

update sources.sources
set config = config || '{"events_url": "https://example.com/jou-jordi/events.ics",
                         "events_time_zone": "America/Chicago"}'
where source_key = 'jou_jordi' and not config ? 'events_url';

-- As in 0043, plus the events feed and its zone when the source has one.
create or replace function sources.sync_request(source_key text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('source_key', s.source_key, 'feed_url', s.config ->> 'feed_url',
    'timeout_ms', kernel.config_int('sources.fetch_timeout_ms', 15000),
    'max_bytes', kernel.config_int('sources.feed_max_bytes', 2000000),
    'sections', coalesce(s.config -> 'sections', '{}'))
    || jsonb_strip_nulls(jsonb_build_object('events_url', s.config ->> 'events_url',
         'events_time_zone', s.config ->> 'events_time_zone'))
  from sources.sources s where s.source_key = sync_request.source_key
$$;

-- Imports a parsed events feed, or records a failed one by its code.
create function sources.record_events(source_key text, items jsonb, error text)
returns table (synced integer, past integer, skipped integer)
language plpgsql
set search_path = ''
as $$
declare
  src sources.sources;
  item jsonb;
  ext_id text;
  tz text;
  lang text := 'en';
begin
  select * into src from sources.sources s where s.source_key = record_events.source_key;
  if not found then
    raise exception 'kv:not_found';
  end if;
  synced := 0; past := 0; skipped := 0;
  if record_events.error is not null then
    insert into sources.sync_state as st (source_key, events_error)
    values (record_events.source_key, left(record_events.error, 2000))
    on conflict on constraint sync_state_pkey do update set events_error = excluded.events_error;
    return next;
    return;
  end if;
  if not exists (
    select from actors.actors a where a.actor_id = src.page_actor_id and a.status = 'active'
  ) then
    raise exception 'kv:not_active';
  end if;
  if jsonb_typeof(record_events.items) is distinct from 'array' then
    raise exception 'kv:invalid';
  end if;
  if src.config ->> 'content_language' in ('en', 'fr', 'lou') then
    lang := src.config ->> 'content_language';
  end if;

  for item in select e.value from jsonb_array_elements(record_events.items) e loop
    ext_id := btrim(item ->> 'external_id');
    if jsonb_typeof(item) <> 'object' or coalesce(length(ext_id), 0) not between 1 and 500 then
      skipped := skipped + 1;
      continue;
    end if;
    begin
      tz := item ->> 'time_zone';
      if events.ends(events.parse_time(item ->> 'starts_at', tz),
                     events.parse_time(item ->> 'ends_at', tz)) <= now() then
        past := past + 1;
        continue;
      end if;
      perform events.upsert_external(src.source_key, ext_id, src.page_actor_id,
                                     item - 'external_id', lang);
      synced := synced + 1;
    exception
      when raise_exception then
        if sqlerrm <> 'kv:invalid' then
          raise;
        end if;
        skipped := skipped + 1;
    end;
  end loop;

  insert into sources.sync_state as st (source_key, events_ok_at, events_error)
  values (record_events.source_key, now(), null)
  on conflict on constraint sync_state_pkey do update set events_ok_at = now(), events_error = null;
  return next;
end
$$;

revoke execute on function sources.record_events(text, jsonb, text) from public, anon, authenticated;
grant execute on function sources.record_events(text, jsonb, text) to service_role;

-- api: server only, for sync-sources ---------------------------------------------------

create function api.sync_events(source_key text, items jsonb, error text default null)
returns table (synced integer, past integer, skipped integer)
language sql
set search_path = ''
as $$ select * from sources.record_events(sync_events.source_key, sync_events.items, sync_events.error) $$;

revoke execute on function api.sync_events(text, jsonb, text) from public, anon, authenticated;
grant execute on function api.sync_events(text, jsonb, text) to service_role;

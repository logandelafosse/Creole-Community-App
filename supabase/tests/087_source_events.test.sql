-- K86: Jou Jordi events. api.sync_events upserts each event as the source's
-- page through events.upsert_external, skips past and refused events, and
-- records a failed fetch in sources.sync_state apart from the feed's outcome.
begin;
select plan(25);
-- The events here are years ahead.
update kernel.config set value = '36500' where key = 'events.max_days_ahead';

-- api.sync_events as the server; the counts as text, or the error.
create function pg_temp.sync(items jsonb, error text default null, key text default 'jou_jordi')
returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  select row(s.synced, s.past, s.skipped)::text into result
  from api.sync_events(key, items, error) s;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- An upcoming in-person event, as sync-sources sends it.
create function pg_temp.ev(id text, title text, extra jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('external_id', id, 'title', title,
    'starts_at', '2099-01-10T19:00:00', 'ends_at', '2099-01-10T21:00:00',
    'time_zone', 'America/Chicago', 'mode', 'in_person', 'place', 'Placeholder Hall') || extra
$$;

create function pg_temp.imported(id text) returns events.events
language sql as $$
  select e.* from events.events e where e.source_key = 'jou_jordi' and e.external_id = id
$$;

create function pg_temp.page() returns uuid
language sql as $$ select page_actor_id from sources.sources where source_key = 'jou_jordi' $$;

create function pg_temp.emitted(kind text) returns bigint
language sql as $$ select count(*) from kernel.domain_events where event_type = kind $$;

create function pg_temp.as_member(account uuid, sql text) returns text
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

select tests.make_member() as id \gset m_

-- Setup and privileges ------------------------------------------------------------------------
select ok(
  (select config ->> 'events_url' from sources.sources where source_key = 'jou_jordi') ~ '^https://',
  'the Jou Jordi source names its events feed (placeholder)');
select is(
  sources.sync_request('jou_jordi') - 'source_key' - 'feed_url' - 'timeout_ms' - 'max_bytes'
    - 'sections',
  (select jsonb_build_object('events_url', config ->> 'events_url',
     'events_time_zone', 'America/Chicago')
   from sources.sources where source_key = 'jou_jordi'),
  'the tick also posts the events feed and its zone');
select ok(
  not has_function_privilege('authenticated', 'api.sync_events(text,jsonb,text)', 'execute')
  and not has_function_privilege('anon', 'api.sync_events(text,jsonb,text)', 'execute')
  and has_function_privilege('service_role', 'api.sync_events(text,jsonb,text)', 'execute')
  and not has_function_privilege('authenticated', 'sources.record_events(text,jsonb,text)',
    'execute'),
  'only the server may sync events');
select is(
  pg_temp.as_member(:'m_id', $$select (api.sync_events('jou_jordi', '[]', null)).synced::text$$),
  'permission denied for function sync_events', 'a member calling sync_events is refused');

-- Import --------------------------------------------------------------------------------------
select is(pg_temp.sync(jsonb_build_array(pg_temp.ev('e1', 'Placeholder one'),
    pg_temp.ev('e2', 'Placeholder two', '{"mode": "online", "online_url": "https://meet.example.com/x"}'))),
  '(2,0,0)', 'two upcoming events are imported');
select is((pg_temp.imported('e1')).organizer_actor_id, pg_temp.page(),
  'an imported event is organized by the source''s page');
select is((pg_temp.imported('e1')).starts_at, '2099-01-11T01:00:00Z'::timestamptz,
  'a local time is read in the event''s zone');
select is(
  (select row(p.author_actor_id, p.content_language, p.state)::text from content.posts p
   where p.post_id = (pg_temp.imported('e1')).post_id),
  row(pg_temp.page(), 'lou', 'published')::text,
  'an imported event is announced by one post from the page, in the source''s language');
select is((pg_temp.imported('e2')).online_url, 'https://meet.example.com/x',
  'an online event keeps its link');

-- Re-runs ---------------------------------------------------------------------------------------
select is(pg_temp.sync(jsonb_build_array(pg_temp.ev('e1', 'Placeholder one'),
    pg_temp.ev('e2', 'Placeholder two', '{"mode": "online", "online_url": "https://meet.example.com/x"}'))),
  '(2,0,0)', 'a re-run syncs the same events');
select is(
  (select count(*) from events.events where source_key = 'jou_jordi'), 2::bigint,
  'a re-run imports no event twice');
select is(
  (select count(*) from content.posts where author_actor_id = pg_temp.page()
     and subject_type = 'event'), 2::bigint,
  'a re-run announces no event twice');
select is(pg_temp.emitted('event.changed'), 0::bigint, 'an unchanged event emits nothing');

select is(pg_temp.sync(jsonb_build_array(pg_temp.ev('e1', 'Placeholder one, moved',
    '{"place": "Placeholder Park"}'))), '(1,0,0)', 'a changed event syncs');
select is(
  (select row(e.event_id, e.title, e.place, e.post_id)::text from events.events e
   where e.source_key = 'jou_jordi' and e.external_id = 'e1'),
  row((pg_temp.imported('e1')).event_id, 'Placeholder one, moved', 'Placeholder Park',
      (pg_temp.imported('e1')).post_id)::text,
  'a changed event is updated in place, on the same post');
select is(
  (select p.subject_preview ->> 'title' from content.posts p
   where p.post_id = (pg_temp.imported('e1')).post_id),
  'Placeholder one, moved', 'the announcing post shows the change');
select is(pg_temp.emitted('event.changed'), 1::bigint, 'a changed event emits event.changed once');

-- Past and refused events -----------------------------------------------------------------------
select is(pg_temp.sync(jsonb_build_array(
    pg_temp.ev('old', 'Placeholder past', '{"starts_at": "2020-01-10T19:00:00Z", "ends_at": null}'),
    pg_temp.ev('zone', 'Placeholder zone', '{"time_zone": "Mars/Base"}'),
    pg_temp.ev('notitle', ''),
    pg_temp.ev('backwards', 'Placeholder backwards', '{"ends_at": "2099-01-10T18:00:00"}'),
    pg_temp.ev('noplace', 'Placeholder no place', '{"place": null}'),
    pg_temp.ev('http', 'Placeholder http', '{"mode": "online", "online_url": "http://x.example"}'),
    pg_temp.ev('badtime', 'Placeholder bad time', '{"starts_at": "Jan 10"}'),
    jsonb_build_object('title', 'no id'),
    '"not an object"'::jsonb,
    pg_temp.ev('e3', 'Placeholder three'))),
  '(1,1,8)', 'past events are left out, refused ones skipped, and the rest go in');
select is(
  (select array_agg(external_id order by external_id) from events.events where source_key = 'jou_jordi'),
  '{e1,e2,e3}'::text[], 'only the good events are stored');

-- Outcome in sync_state -------------------------------------------------------------------------
update sources.sync_state set last_error = 'fetch:network' where source_key = 'jou_jordi';
select is(
  (select events_error is null and events_ok_at is not null from sources.sync_state
   where source_key = 'jou_jordi'), true, 'a good run sets events_ok_at');
select is(pg_temp.sync('[]', 'fetch:timeout'), '(0,0,0)', 'a failed events fetch is recorded');
select is(
  (select row(events_error, last_error)::text from sources.sync_state where source_key = 'jou_jordi'),
  row('fetch:timeout', 'fetch:network')::text,
  'the events error is kept apart from the feed''s');
select is(pg_temp.sync('[]'), '(0,0,0)', 'an empty feed is a good run');
select is(
  (select events_error from sources.sync_state where source_key = 'jou_jordi'), null,
  'the next good run clears the events error');
select is(pg_temp.sync('[]', null, 'nope'), 'kv:not_found', 'an unknown source is refused');

select * from finish();
rollback;

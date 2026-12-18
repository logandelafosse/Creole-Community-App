-- K75: the Jou Jordi sync. The tick picks sources due by
-- sources.sync_interval_minutes; api.sync_source ingests a parsed feed or
-- records a failed fetch in sources.sync_state.
begin;
select plan(25);

-- api.sync_source as the server; the counts as text, or the error.
create function pg_temp.sync(source_key text, items jsonb, error text default null) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  select row(s.ingested, s.updated, s.unchanged, s.skipped)::text into result
  from api.sync_source(source_key, items, error) s;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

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

create function pg_temp.item(id text, headline text, extra jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('external_id', id, 'headline', headline,
    'url', 'https://example.com/a/' || id, 'published_at', '2026-12-10T12:00:00Z') || extra
$$;

-- Is a source due now?
create function pg_temp.due(key text) returns boolean
language sql as $$ select exists (select from sources.due_sources() d where d.source_key = key) $$;

create function pg_temp.ran_ago(key text, minutes integer) returns void
language sql as $$
  update sources.sync_state set last_run_at = now() - make_interval(mins => minutes)
  where source_key = key
$$;

select tests.make_member() as id \gset m_

-- Setup ---------------------------------------------------------------------------------
select is(kernel.config_int('sources.sync_interval_minutes', 0), 30,
  'the sync interval is in kernel.config (placeholder 30 minutes)');
select ok(
  (select config ->> 'feed_url' from sources.sources where source_key = 'jou_jordi') ~ '^https://',
  'the Jou Jordi source names its feed');
select is(
  (select row(d.source_key, d.feed_url)::text from sources.due_sources() d
   where d.source_key = 'jou_jordi'),
  (select row(s.source_key, s.config ->> 'feed_url')::text from sources.sources s
   where s.source_key = 'jou_jordi'),
  'a source that never ran is due, with its feed');

-- Privileges ------------------------------------------------------------------------------
select ok(
  not has_function_privilege('authenticated', 'api.sync_source(text,jsonb,text)', 'execute')
  and not has_function_privilege('anon', 'api.sync_source(text,jsonb,text)', 'execute')
  and has_function_privilege('service_role', 'api.sync_source(text,jsonb,text)', 'execute'),
  'only the service role can sync');
select matches(
  pg_temp.as_account(:'m_id', $$select (api.sync_source('jou_jordi', '[]', null)).ingested::text$$),
  'permission denied', 'a member calling sync_source is refused');
select ok(
  not has_function_privilege('authenticated', 'sources.sync_tick()', 'execute')
  and not has_function_privilege('authenticated', 'sources.due_sources()', 'execute')
  and not has_function_privilege('authenticated', 'sources.sync_request(text)', 'execute'),
  'members cannot run the tick');

-- A successful sync -------------------------------------------------------------------------
select is(pg_temp.sync('jou_jordi', jsonb_build_array(
    pg_temp.item('s1', 'Sample headline 1', jsonb_build_object('section',
      (select e.key from sources.sources s, jsonb_each_text(s.config -> 'sections') e
       where s.source_key = 'jou_jordi' and e.value = 'news'))),
    pg_temp.item('s2', 'Fish & chips <b>stay</b> as written'))),
  '(2,0,0,0)', 'a sync ingests the new items');
select is(
  (select row(last_run_at = now(), last_ok_at = now(), last_error)::text
   from sources.sync_state where source_key = 'jou_jordi'),
  row(true, true, null::text)::text, 'a success sets last_run_at and last_ok_at and clears the error');
select is((select section from sources.articles where external_id = 's1'), 'news',
  'the category maps to its section code through the source config');
select is((select headline from sources.articles where external_id = 's2'),
  'Fish & chips <b>stay</b> as written', 'a headline is stored exactly as written');
select ok(
  pg_temp.as_account(:'m_id', $$select string_agg(headline, ',') from api.list_articles(null, null)$$)
  ~ 'Sample headline 1', 'the new article is in the app after one sync');
select is(pg_temp.sync('jou_jordi', jsonb_build_array(
    pg_temp.item('s3', 'Sample headline 3'),
    '{"headline": "no id, no link"}'::jsonb)),
  '(1,0,0,1)', 'a malformed item is skipped and the rest go in');

-- The interval -------------------------------------------------------------------------------
select ok(not pg_temp.due('jou_jordi'), 'just synced: not due');
select pg_temp.ran_ago('jou_jordi', 29);
select ok(not pg_temp.due('jou_jordi'), '29 minutes after a run: not due');
select pg_temp.ran_ago('jou_jordi', 30);
select ok(pg_temp.due('jou_jordi'), '30 minutes after a run: due, so a new article is in within the window');
update kernel.config set value = '10' where key = 'sources.sync_interval_minutes';
select pg_temp.ran_ago('jou_jordi', 11);
select ok(pg_temp.due('jou_jordi'), 'the interval is read from kernel.config');
update kernel.config set value = '30' where key = 'sources.sync_interval_minutes';
select sources.register_source('test_feedless',
  actors.upsert_organization('test', 'feedless', 'Test page', organization_type => 'media'),
  'rss', '{"content_language": "en"}');
select ok(not pg_temp.due('test_feedless'), 'a source without a feed is never due');

-- A failed fetch ------------------------------------------------------------------------------
update sources.sync_state set last_ok_at = now() - interval '1 hour', last_run_at = now() - interval '1 hour'
where source_key = 'jou_jordi';
select is(pg_temp.sync('jou_jordi', '[]', 'fetch:timeout'), '(0,0,0,0)',
  'a failed fetch ingests nothing');
select is(
  (select row(last_run_at = now(), last_ok_at < now() - interval '59 minutes', last_error)::text
   from sources.sync_state where source_key = 'jou_jordi'),
  row(true, true, 'fetch:timeout')::text,
  'a failure records last_error and last_run_at and keeps last_ok_at');
select ok(not pg_temp.due('jou_jordi'), 'after a failure the source waits for the next run');
select pg_temp.ran_ago('jou_jordi', 30);
select ok(pg_temp.due('jou_jordi'), 'and is retried on the next run');
select is(pg_temp.sync('nope', '[]'), 'kv:not_found', 'an unknown source is refused');

-- The tick ----------------------------------------------------------------------------------
select is(sources.sync_tick(), null, 'the sync tick is a no-op until configured');
select ok(pg_get_functiondef('sources.sync_tick()'::regprocedure) ~ '/sync-sources.*sources\.sync_request',
  'the tick calls sync-sources with sources.sync_request');
select is(sources.sync_request('jou_jordi') - 'events_url' - 'events_time_zone',
  (select jsonb_build_object('source_key', 'jou_jordi', 'feed_url', config ->> 'feed_url',
     'timeout_ms', 15000, 'max_bytes', 2000000, 'sections', config -> 'sections')
   from sources.sources where source_key = 'jou_jordi' and config -> 'sections' <> '{}'),
  'the tick posts the key, the feed, the fetch limits and the section names');

select * from finish();
rollback;

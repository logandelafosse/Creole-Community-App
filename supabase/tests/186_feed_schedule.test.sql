-- The feed list on a schedule (0163): which feeds are due, how a run is claimed and asked for,
-- how a source's health follows its feeds, Jou Jordi's feeds, and stories kept out of the
-- timelines and the source cap. All story text is an English placeholder.
begin;
select plan(65);

-- As the server; the first column as text, or the error.
create function pg_temp.as_server(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- A feed by the last part of its address.
create function pg_temp.feed(name text) returns uuid
language sql as $$
  select f.feed_id from sources.feeds f
  where f.feed_url in ('https://joujordi.org/' || name || '?format=RSS', 'https://example.com/' || name)
$$;
create function pg_temp.name(feed uuid) returns text
language sql as $$
  select substring(f.feed_url from '^https://[^/]+/([^?]*)') from sources.feeds f where f.feed_id = feed
$$;
create function pg_temp.switch(name text, state text) returns text
language sql as $$
  select pg_temp.as_server(format('select sources.switch_feed(%L, %L)', pg_temp.feed(name), state))
$$;
create function pg_temp.due(how_many integer default 100) returns text
language sql as $$
  select coalesce(string_agg(pg_temp.name(d.feed_id), ',' order by d.nr), '')
  from sources.due_feeds(how_many) with ordinality d (feed_id, last_run_at, nr)
$$;
create function pg_temp.sync(name text, extra text default '', items jsonb default '[]') returns text
language sql as $$
  select pg_temp.as_server(format(
    'select row(s.ingested, s.updated, s.unchanged, s.skipped)::text from api.sync_feed(%L, %L%s) s',
    pg_temp.feed(name), items, extra))
$$;
create function pg_temp.set_state(name text, run_ago interval, failed integer default 0) returns void
language sql as $$
  update sources.feed_state set last_run_at = now() - run_ago, failures = failed
  where feed_id = pg_temp.feed(name)
$$;
-- The source's row that the health check reads.
create function pg_temp.rollup(key text default 'jou_jordi') returns text
language sql as $$
  select row(date_trunc('minute', now() - st.last_ok_at), st.last_error)::text
  from sources.sync_state st where st.source_key = key
$$;
create function pg_temp.health() returns text
language sql as $$
  select c.status from ops.expectations e cross join lateral ops.run_check(e) c
  where e.key = 'sync_sources'
$$;
create function pg_temp.item(slug text, days numeric default 0.1) returns jsonb
language sql as $$
  select jsonb_build_object('external_id', slug, 'slug', slug, 'headline', slug,
    'url', 'https://example.com/a/' || slug, 'published_at', now() - days * interval '1 day')
$$;
create function pg_temp.shown(account uuid) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  select coalesce(string_agg(t.subject_preview ->> 'headline', ',' order by t.subject_preview ->> 'headline'), '')
  into result from api.get_timeline('everyone') t where t.subject_type = 'article';
  perform tests.reset_role();
  return result;
end $$;

update ops.expectations set watched = true where key = 'sync_sources';
select tests.make_member() as id \gset m_

-- Jou Jordi's feeds ------------------------------------------------------------------------
select is(
  array(select row(pg_temp.name(f.feed_id), f.language, f.section_code, f.section_name, f.announce)::text
        from sources.feeds f where f.source_key = 'jou_jordi' order by f."position"),
  array['(lapolitik-kr,lou,news,Nouvèl,t)', '(lapolitik-en,en,news,News,t)',
        '(komminik-kr,lou,press,Komminiké,t)', '(komminik-en,en,press,Opinion,t)',
        '(rst-kr,lou,recipe,Résèt,t)', '(rst-en,en,recipe,Recipes,t)',
        '(lamizikpartou-kr,lou,music,"Lamizik Partou",t)',
        '(lamizikpartou-en,en,music,"Music Everywhere",t)',
        '(laboushdou-1-kr,lou,reviews,"Laboush Dou",t)', '(laboushdou-1-en,en,reviews,Soapbox,t)',
        '(podkast-kr,lou,podcast,Podkast,f)', '(podkast-en,en,podcast,Podcast,f)',
        '(litrati-kr,lou,literature,Litérati,t)', '(litrati-en,en,literature,Literature,t)',
        '(zvnmen-kr,lou,notices,Zévénmen,t)', '(zvnmen-en,en,notices,Events,t)'],
  'the 16 feeds, with the publisher''s own section names; the podcast is never announced');
select is(
  (select count(*)::integer from sources.feeds f
   where f.source_key = 'jou_jordi' and f.state = 'paused' and f.adapter = 'jou_jordi'
     and f.interval_minutes = 60 and f.feed_url ~ '^https://joujordi\.org/[a-z0-9-]+\?format=RSS$'),
  16, 'every one is paused, hourly and read by its own adapter');
select is(
  (select row(config ? 'feed_url', config ? 'events_url', config ? 'sections')::text
   from sources.sources where source_key = 'jou_jordi'),
  '(f,f,t)', 'the placeholder addresses are gone and the rest of the settings stay');
select is(
  (select row(last_error, events_error)::text from sources.sync_state where source_key = 'jou_jordi'),
  '(,)', 'and no error of theirs is left');
select is(kernel.config_int('sources.sync_interval_minutes', 0), 60, 'health expects an hourly sync');

-- Who can call it --------------------------------------------------------------------------
select is(
  (select count(*)::integer
   from unnest(array[
     'sources.feed_request(uuid)', 'sources.due_feeds(integer)', 'sources.claim_feeds(integer)',
     'sources.roll_up_feeds(text)', 'sources.withdraw_story(uuid)', 'sources.switch_feed(uuid,text)',
     'sources.sync_tick()']) f
   where has_function_privilege('authenticated', f, 'execute')
      or has_function_privilege('anon', f, 'execute')
      or not has_function_privilege('service_role', f, 'execute')),
  0, 'only the server can call the functions');

-- A source with no active feed ----------------------------------------------------------------
select is(pg_temp.due(), '', 'a paused feed is never due');
select is(pg_temp.rollup(), '(,)', 'a source with every feed paused has no good run and no error');
select is(pg_temp.health(), 'warn', 'so it is neither healthy nor failing');
select sources.register_source('test_feeds',
  actors.upsert_organization('test', 'feeds', 'Test page', organization_type => 'media'),
  'rss', '{"content_language": "en"}');
select sources.register_feed('test_feeds', 'https://example.com/daily/news', 'en', 'news', 'News');
select is(pg_temp.rollup('test_feeds'), '(,)', 'the check knows a new source from its first feed on');
delete from sources.sources where source_key = 'test_feeds';
select is(pg_temp.rollup('test_feeds'), null, 'a source can still be deleted with its feeds');

update sources.sources set config = config || '{"feed_url": "https://example.com/feed"}'
where source_key = 'jou_jordi';
update sources.sync_state set last_ok_at = now() - interval '5 minutes' where source_key = 'jou_jordi';
select pg_temp.switch('rst-en', 'paused');
select is(pg_temp.rollup(), '(00:05:00,)', 'a source read by its feed_url keeps its own state');
update sources.sources set config = config - 'feed_url' where source_key = 'jou_jordi';

-- Due feeds -----------------------------------------------------------------------------------
select pg_temp.switch(n, 'active') from unnest(array['rst-en', 'lapolitik-en', 'lapolitik-kr']) n;
select is(pg_temp.due(), 'lapolitik-kr,lapolitik-en,rst-en', 'active feeds that never ran are due, in their order');
select is((select count(*)::integer from sources.due_feeds()), 2, 'two at a time, so all of them never land together');
select pg_temp.set_state('lapolitik-kr', '59 minutes'), pg_temp.set_state('lapolitik-en', '60 minutes'),
  pg_temp.set_state('rst-en', '3 hours');
select is(pg_temp.due(), 'rst-en,lapolitik-en', 'a feed is due an hour after its last run, the longest wait first');
update sources.feeds set interval_minutes = 30 where feed_id = pg_temp.feed('lapolitik-kr');
select ok(pg_temp.due() ~ 'lapolitik-kr', 'the interval is the feed''s own');
update sources.feeds set interval_minutes = 60 where feed_id = pg_temp.feed('lapolitik-kr');

-- After errors: waits of 60, 60, 120, 120 minutes.
create function pg_temp.waits(failed integer, minutes integer, every integer default 60) returns boolean
language plpgsql as $$
begin
  update sources.feeds set interval_minutes = every where feed_id = pg_temp.feed('rst-en');
  perform pg_temp.set_state('rst-en', make_interval(mins => minutes - 1), failed);
  if pg_temp.due() ~ 'rst-en' then return false; end if;
  perform pg_temp.set_state('rst-en', make_interval(mins => minutes), failed);
  return pg_temp.due() ~ 'rst-en';
end $$;
select ok(pg_temp.waits(1, 60), 'after one failure a feed is tried again after its interval');
select ok(pg_temp.waits(2, 120), 'after a second one it waits twice as long');
select ok(pg_temp.waits(3, 120) and pg_temp.waits(1000, 120), 'and never longer than two hours');
select ok(pg_temp.waits(2, 20, 10) and pg_temp.waits(3, 40, 10), 'the wait doubles from the feed''s interval');
select ok(pg_temp.waits(5, 240, 240), 'a feed read less often than that keeps its interval');
update kernel.config set value = '90' where key = 'sources.feed_backoff_max_minutes';
select ok(pg_temp.waits(4, 90), 'the longest wait is in kernel.config');
update kernel.config set value = '120' where key = 'sources.feed_backoff_max_minutes';

-- What a run is asked for ------------------------------------------------------------------------
select is(
  sources.feed_request(pg_temp.feed('rst-en')),
  jsonb_build_object('feed_id', pg_temp.feed('rst-en'),
    'feed_url', 'https://joujordi.org/rst-en?format=RSS', 'adapter', 'jou_jordi', 'etag', null,
    'last_modified', null, 'follow_older', true, 'timeout_ms', 15000, 'max_bytes', 2000000),
  'the first load asks for the older pages');
select pg_temp.sync('rst-en', $$, null, '"v1"', 'Mon, 01 Jun 2026 00:00:00 GMT'$$,
  jsonb_build_array(pg_temp.item('recipe')));
select is(
  sources.feed_request(pg_temp.feed('rst-en')) - array['feed_id', 'feed_url', 'adapter', 'timeout_ms', 'max_bytes'],
  '{"etag": "\"v1\"", "last_modified": "Mon, 01 Jun 2026 00:00:00 GMT", "follow_older": false}',
  'later runs don''t, and send the validators of the last good read');
select pg_temp.sync('rst-en', $$, 'fetch:timeout'$$);
select is(sources.feed_request(pg_temp.feed('rst-en')) ->> 'etag', '"v1"', 'an error keeps the validators');
select is(sources.feed_request(gen_random_uuid()), null, 'an unknown feed has no request');

-- Claiming --------------------------------------------------------------------------------------------
select pg_temp.set_state(n, '1 day') from unnest(array['rst-en', 'lapolitik-kr', 'lapolitik-en']) n;
select pg_temp.set_state('rst-en', '2 days');
create temp table claimed as select * from sources.claim_feeds();
select is(
  (select string_agg(pg_temp.name((request ->> 'feed_id')::uuid) || ' ' || timeout_ms, ',' order by timeout_ms)
   from claimed),
  'rst-en 60000,lapolitik-kr 150000', 'a tick takes two runs; a first load gets longer to answer');
select is(
  (select count(*)::integer from claimed c
   where c.request = sources.feed_request((c.request ->> 'feed_id')::uuid)),
  2, 'each with its request');
select is(pg_temp.due(), 'lapolitik-en', 'a claimed run isn''t due again');
select ok(pg_get_functiondef('sources.sync_tick()'::regprocedure)
  ~ 'sources\.due_sources\(\).*sources\.claim_feeds\(\).*/sync-sources.*timeout_milliseconds := due\.timeout_ms',
  'the tick posts the sources and the claimed feeds');
select is(sources.sync_tick(), null, 'the tick is a no-op until configured');
select is(pg_temp.due(), 'lapolitik-en', 'and claims nothing then');

-- The source's health ---------------------------------------------------------------------------------------
select is(pg_temp.health(), 'warn', 'feeds not read yet, and one that failed after a good read, warn');
select pg_temp.sync('lapolitik-en', $$, 'parse:not_rss'$$);
select is(pg_temp.health(), 'warn', 'so does one that fails before its first good read, just switched on');
select pg_temp.sync('rst-en');
update sources.feed_state set last_error = null where feed_id = pg_temp.feed('lapolitik-en');
select pg_temp.sync(n) from unnest(array['rst-en', 'lapolitik-kr']) n;
select is(pg_temp.rollup(), '(00:00:00,"lapolitik-en not_read_yet")', 'one feed never read: the source says which');
select pg_temp.sync('lapolitik-en', '', jsonb_build_array(pg_temp.item('politics')));
select is(pg_temp.rollup(), '(00:00:00,)', 'every feed read: the source is good');
select is(pg_temp.health(), 'pass', 'and healthy');
update sources.feed_state set last_ok_at = now() - interval '4 hours'
where feed_id = pg_temp.feed('lapolitik-en');
select is(pg_temp.rollup(), '(04:00:00,)', 'the source is as old as its oldest active feed');
select is(pg_temp.health(), 'warn', 'so one feed that stopped shows');
select pg_temp.sync('lapolitik-en', $$, null, null, null, true$$);
select is(pg_temp.rollup(), '(00:00:00,)', '"not modified" is a good run');

select pg_temp.sync('lapolitik-en', $$, 'fetch:http_404'$$);
select is(pg_temp.rollup(), '(00:00:00,"lapolitik-en fetch:http_404")', 'an error names its feed''s path and code');
select is(pg_temp.health(), 'warn', 'and warns while the last good run is recent');
select pg_temp.sync('rst-en');
select is(pg_temp.rollup(), '(00:00:00,"lapolitik-en fetch:http_404")', 'another feed''s good run doesn''t hide it');
select pg_temp.switch('lapolitik-en', 'paused');
select is(pg_temp.rollup(), '(00:00:00,)', 'pausing the feed takes its error away');
update sources.feed_state set last_ok_at = now() - interval '9 days', failures = 7
where feed_id = pg_temp.feed('lapolitik-en');
select is(pg_temp.rollup(), '(00:00:00,)', 'a paused feed''s age doesn''t count');
select pg_temp.switch('lapolitik-en', 'active');
select is(
  (select row(last_run_at, last_ok_at, last_error, failures, backfilled_at is not null)::text
   from sources.feed_state where feed_id = pg_temp.feed('lapolitik-en')),
  '(,,,0,t)', 'switched on again, a feed starts a new record and is due at once, not as a first load');
select is(pg_temp.health(), 'warn', 'and isn''t called failing for the time it was off');
select pg_temp.switch('lapolitik-kr', 'active');
select ok((select last_ok_at is not null from sources.feed_state where feed_id = pg_temp.feed('lapolitik-kr')),
  'switching on a feed that is on changes nothing');

-- The cap of Everyone counts what it could show ----------------------------------------------------------------
update kernel.config set value = '2' where key = 'feed.source_daily_cap';
select pg_temp.switch('komminik-en', 'active');
select pg_temp.sync('komminik-en', '', jsonb_build_array(pg_temp.item('old0')));
select pg_temp.switch('zvnmen-en', 'active');
select pg_temp.sync('zvnmen-en', '', (select jsonb_agg(pg_temp.item('old' || n)) from generate_series(1, 5) n));
select pg_temp.sync('komminik-en', '', jsonb_build_array(pg_temp.item('new1'), pg_temp.item('new2'), pg_temp.item('new3')));
-- Backfilled posts come first in the day.
update content.posts set created_at = created_at - interval '1 millisecond' where not in_feed;
select is(cardinality(string_to_array(pg_temp.shown(:'m_id'), ',')), 2,
  'a first load doesn''t use up the day''s places, and the cap still holds');
update kernel.config set value = '3' where key = 'feed.source_daily_cap';

-- Withdrawing a story by hand ------------------------------------------------------------------------------------
select a.article_id as id from sources.articles a where a.external_id = 'new1' \gset s_
select pg_temp.as_server(format('select sources.withdraw_story(%L)', :'s_id'));
select is(
  (select row(a.withdrawn_at is not null, a.withdrawn_in_feed, p.in_feed, p.state)::text
   from sources.articles a join content.posts p using (post_id) where a.article_id = :'s_id')
  || (select count(*) from kernel.domain_events d
      where d.event_type = 'article.withdrawn' and d.payload = jsonb_build_object('article_id', :'s_id')),
  '(t,t,f,published)1', 'a story withdrawn by hand leaves the timelines, keeps its post and says so once');
select pg_temp.as_server(format('select sources.withdraw_story(%L)', :'s_id'));
select is(
  (select withdrawn_in_feed from sources.articles where article_id = :'s_id'), true,
  'a second time changes nothing');
select pg_temp.sync('komminik-en', '', jsonb_build_array(pg_temp.item('new1')));
select is(
  (select row(a.withdrawn_at, p.in_feed)::text
   from sources.articles a join content.posts p using (post_id) where a.article_id = :'s_id'),
  '(,t)', 'it comes back when a read has it again');
select is(pg_temp.as_server(format('select sources.withdraw_story(%L)', gen_random_uuid())), 'kv:not_found',
  'an unknown story is refused');

-- A feed never read has an age too: since it was switched on --------------------------------------------------
-- Every feed on and just read, but for what each case below changes.
create function pg_temp.all_read(ok_ago interval default '0') returns void
language sql as $$
  update sources.feeds set state = 'active' where source_key = 'jou_jordi';
  update sources.feed_state st
  set last_run_at = now(), last_ok_at = now() - ok_ago, last_error = null, failures = 0,
      active_since = now() - interval '30 days'
  from sources.feeds f where f.feed_id = st.feed_id and f.source_key = 'jou_jordi';
$$;
create function pg_temp.off_and_on(name text) returns void
language sql as $$
  select pg_temp.switch(name, 'paused');
  select pg_temp.switch(name, 'active');
$$;
create function pg_temp.on_since(name text, ago interval) returns void
language sql as $$
  update sources.feed_state set active_since = now() - ago, last_ok_at = null
  where feed_id = pg_temp.feed(name)
$$;

select pg_temp.all_read();
select is(pg_temp.health(), 'pass', '16 feeds just read are healthy');
select pg_temp.off_and_on('lapolitik-kr');
select is(pg_temp.rollup() || pg_temp.health(), '(00:00:00,"lapolitik-kr not_read_yet")warn',
  'one just switched on warns');
select pg_temp.sync('lapolitik-kr', $$, 'fetch:timeout'$$);
select is(pg_temp.rollup() || pg_temp.health(), '(00:00:00,"lapolitik-kr fetch:timeout")warn',
  'one timeout on it, with 15 healthy feeds, doesn''t fail the source');
select pg_temp.off_and_on('lapolitik-kr');
select pg_temp.on_since('lapolitik-kr', '5 hours');
select is(pg_temp.health(), 'warn', 'one that hasn''t answered for 5 intervals still warns');
select pg_temp.on_since('lapolitik-kr', '7 hours');
select is(pg_temp.health(), 'fail', 'after 6 intervals it fails');
select pg_temp.on_since('lapolitik-kr', '9 days');
select is(pg_temp.rollup() || pg_temp.health(), '("9 days","lapolitik-kr not_read_yet")fail',
  'as does one that never answered in 9 days');
select pg_temp.sync('lapolitik-en', $$, 'fetch:http_404'$$);
select is(pg_temp.rollup(), '("9 days","lapolitik-en fetch:http_404")',
  'an error is named before a feed not read yet, and doesn''t hide its age');

select pg_temp.all_read('9 days');
select pg_temp.off_and_on('lapolitik-kr');
select is(pg_temp.health(), 'fail', 'switching one feed off and on doesn''t hide 15 that stopped');

-- A publisher whose page is switched off: its reads would be refused.
update sources.feed_state set last_run_at = null;
select is(cardinality(string_to_array(pg_temp.due(), ',')), 16, 'the feeds of an active page are due');
update actors.actors a set status = 'inactive'
from sources.sources s where s.source_key = 'jou_jordi' and a.actor_id = s.page_actor_id;
select is(pg_temp.due(), '', 'those of a page that is switched off aren''t');
select is(pg_temp.health(), 'fail', 'but they still count, so the source fails once they are old');
update sources.feeds set state = 'paused' where source_key = 'jou_jordi';
select is(pg_temp.rollup() || pg_temp.health(), '(,)warn', 'with no feed on it warns');

select * from finish();
rollback;

-- One story, one post, a version per language: sources.feeds, api.sync_feed and the rules on
-- matching, announcing and withdrawing (0158). All text is an English placeholder, also in
-- the versions of other languages.
begin;
select plan(166);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  if account is null then
    perform tests.set_anon();
  else
    perform tests.set_member(account);
  end if;
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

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

create function pg_temp.sync(feed uuid, items jsonb, extra text default '') returns text
language sql as $$
  select pg_temp.as_server(format(
    'select row(s.ingested, s.updated, s.unchanged, s.skipped)::text
     from api.sync_feed(%L, %L%s) s', feed, items, extra))
$$;

create function pg_temp.feed(url text, language text, section text, more text default '')
returns uuid
language sql as $$
  select pg_temp.as_server(format(
    'select sources.register_feed(%L, %L, %L, %L, %L%s)', 'jou_jordi',
    'https://example.com/' || url, language, section, 'Name ' || language, more))::uuid
$$;

-- An item `days` old. Its id differs per language, its slug doesn't.
create function pg_temp.item(lang text, slug text, days numeric, extra jsonb default '{}')
returns jsonb
language sql as $$
  select jsonb_build_object('external_id', lang || ':' || slug, 'slug', slug,
    'headline', slug || ' ' || lang, 'teaser', 'Teaser ' || lang,
    'url', 'https://example.com/' || lang || '/' || slug,
    'published_at', now() - days * interval '1 day') || extra
$$;

-- With several stories of one slug, the first.
create function pg_temp.story(slug text, section text default 'news') returns sources.articles
language sql as $$
  select a from sources.articles a
  where a.source_key = 'jou_jordi' and a.pair_key = section || '/' || slug
  order by a.pair_number limit 1
$$;
create function pg_temp.post(slug text, section text default 'news') returns content.posts
language sql as $$
  select p from content.posts p where p.post_id = (pg_temp.story(slug, section)).post_id
$$;
create function pg_temp.posts() returns integer
language sql as $$
  select count(*)::integer from content.posts p
  join sources.sources s on s.page_actor_id = p.author_actor_id and s.source_key = 'jou_jordi'
  where p.subject_type = 'article'
$$;
create function pg_temp.events() returns bigint
language sql as $$ select count(*) from kernel.domain_events $$;

-- What a member's timeline and News tab show, by slug.
create function pg_temp.shown(account uuid, kind text default 'everyone', id uuid default null)
returns text
language sql as $$
  select pg_temp.as_account(account, format(
    $q$select coalesce(string_agg(split_part(t.subject_preview ->> 'headline', ' ', 1), ','
                                  order by t.subject_preview ->> 'headline'), '')
       from api.get_timeline(%L, %L) t where t.subject_type = 'article'$q$, kind, id))
$$;
create function pg_temp.listed(account uuid) returns text
language sql as $$
  select pg_temp.as_account(account,
    $q$select coalesce(string_agg(split_part(t.headline, ' ', 1), ',' order by t.headline), '')
       from api.list_articles() t$q$)
$$;

select tests.make_member() as id \gset m_
select tests.make_member() as id \gset o_
select page_actor_id as id from sources.sources where source_key = 'jou_jordi' \gset page_
update kernel.config set value = '0' where key = 'feed.source_daily_cap';

-- Who can read and call it -------------------------------------------------------------------
select is(
  (select string_agg(c.relname, ',' order by c.relname) from pg_catalog.pg_class c
   where c.relnamespace = 'sources'::regnamespace and c.relrowsecurity
     and c.relname in ('feeds', 'feed_state', 'article_versions')),
  'article_versions,feed_state,feeds', 'RLS is on for the three tables');
select is(
  pg_temp.as_account(who, format('select count(*)::text from sources.%I', t)),
  'permission denied for schema sources',
  format('%s can''t read sources.%s', coalesce(name, '?'), t))
from (values (:'m_id'::uuid, 'a member'), (null, 'a visitor')) w (who, name)
cross join unnest(array['feeds', 'feed_state', 'article_versions']) t;
select is(
  (select count(*)::integer
   from unnest(array[
     'api.sync_feed(uuid,jsonb,text,text,text,boolean)',
     'sources.record_feed_sync(uuid,jsonb,text,text,text,boolean)',
     'sources.record_feed_item(sources.feeds,uuid,jsonb,text[],boolean)',
     'sources.record_missing(sources.feeds,uuid,text[])',
     'sources.register_feed(text,text,text,text,text,text,boolean,integer,integer)',
     'sources.switch_feed(uuid,text)', 'sources.story_preview(uuid)',
     'sources.refresh_story(uuid)', 'content.switch_subject_in_feed(uuid,text,uuid,boolean)',
     'content.switch_subject_language(uuid,text,uuid,text)']) f
   where has_function_privilege('authenticated', f, 'execute')
      or has_function_privilege('anon', f, 'execute')
      or not has_function_privilege('service_role', f, 'execute')),
  0, 'only the server can call the new functions');
select matches(
  pg_temp.as_account(who, format($$select api.sync_feed(%L, '[]')::text$$, gen_random_uuid())),
  'permission denied', 'a call to sync_feed is refused for ' || name)
from (values (:'m_id'::uuid, 'a member'), (null, 'a visitor')) w (who, name);

-- Feeds --------------------------------------------------------------------------------------
select pg_temp.feed('news-kr', 'lou', 'news', $$, 'jou_jordi'$$) as id \gset kr_
select pg_temp.feed('news-en', 'en', 'news', $$, 'jou_jordi'$$) as id \gset en_
select is(
  (select row(f.state, f.adapter, f.announce, f.interval_minutes, st.backfilled_at)::text
   from sources.feeds f join sources.feed_state st using (feed_id) where f.feed_id = :'kr_id'),
  row('paused', 'jou_jordi', true, 60, null::timestamptz)::text, 'a new feed is paused');
select is(pg_temp.sync(:'kr_id', '[]'), 'kv:not_active', 'a paused feed''s read is refused');
select is(pg_temp.sync(gen_random_uuid(), '[]'), 'kv:not_found', 'an unknown feed is refused');
select is(
  pg_temp.as_server(format(
    $$select sources.register_feed('jou_jordi', %L, %L, %L, 'Name', %L)$$, u, l, s, a)),
  'kv:invalid', 'no feed with ' || why)
from (values
  ('http://example.com/x', 'en', 'press', 'rss', 'an address that isn''t https'),
  ('https://example.com/x', 'de', 'press', 'rss', 'a language no post can have'),
  ('https://example.com/x', 'en', 'Press', 'rss', 'a bad section code'),
  ('https://example.com/x', 'en', 'press', 'atom', 'an unknown adapter'),
  ('https://example.com/news-en', 'en', 'press', 'rss', 'another feed''s address')
) v (u, l, s, a, why);
select is(
  pg_temp.as_server(format($$select sources.switch_feed(%L, 'stopped')$$, :'kr_id')),
  'kv:invalid', 'a feed is paused or active, nothing else');
select is(
  pg_temp.as_server(format($$select sources.switch_feed(%L, 'active')$$, gen_random_uuid())),
  'kv:not_found', 'an unknown feed has no state to set');
select pg_temp.as_server(format($$select sources.switch_feed(%L, 'active')$$, id))
from (values (:'kr_id'::uuid), (:'en_id')) f (id) \g /dev/null
select is((select count(*)::integer from sources.feeds where state = 'active'), 2,
  'both feeds are on');
select is(pg_temp.sync(:'kr_id', '{}'), 'kv:invalid', 'items must be an array');
update actors.actors set status = 'inactive' where actor_id = :'page_id';
select is(pg_temp.sync(:'kr_id', '[]'), 'kv:not_active', 'an inactive page takes nothing in');
update actors.actors set status = 'active' where actor_id = :'page_id';

-- Failures and "not modified" before the first good read --------------------------------------
select is(pg_temp.sync(:'kr_id', '[]', $$, 'fetch:timeout'$$), '(0,0,0,0)', 'a failure is recorded');
select is(pg_temp.sync(:'kr_id', '[]', $$, 'fetch:timeout'$$), '(0,0,0,0)', 'and a second one');
select is(
  (select row(last_error, failures, last_run_at is not null, last_ok_at, backfilled_at)::text
   from sources.feed_state where feed_id = :'kr_id'),
  row('fetch:timeout', 2, true, null::timestamptz, null::timestamptz)::text,
  'its code and the number of failures in a row are kept');
select is(pg_temp.sync(:'kr_id', '[]', ', not_modified => true'), '(0,0,0,0)', 'not modified');
select is(
  (select row(last_error, failures, last_ok_at is not null, backfilled_at)::text
   from sources.feed_state where feed_id = :'kr_id'),
  row(null::text, 0, true, null::timestamptz)::text,
  'is a good run, but not the first read of the stories');

select is(pg_temp.sync(:'kr_id', '[]'), '(0,0,0,0)', 'an empty read is a good run');
select is((select backfilled_at from sources.feed_state where feed_id = :'kr_id'), null,
  'but not the first read of the stories either');

-- The first good read announces nothing, whichever language runs first ------------------------
select is(pg_temp.sync(:'kr_id',
    jsonb_build_array(pg_temp.item('lou', 'fresh', 1, '{"body": "BODYTEXT", "content": "BODYTEXT"}'),
      pg_temp.item('lou', 'old', 40), pg_temp.item('lou', 'oldest', 400)),
    $$, etag => 'tag1', last_modified => 'yesterday'$$),
  '(3,0,0,0)', 'the first good read of one language: three stories');
select is(
  (select row(etag, last_modified, last_item_count, backfilled_at is not null)::text
   from sources.feed_state where feed_id = :'kr_id'),
  row('tag1', 'yesterday', 3, true)::text, 'the answer''s headers and size are kept');
select is(pg_temp.shown(:'m_id'), '', 'nothing is announced, not even yesterday''s story');
select is(pg_temp.listed(:'m_id'), 'fresh,old,oldest', 'but the News tab lists them');
select pg_temp.sync(:'kr_id', '[]', $$, 'fetch:timeout'$$) \g /dev/null
select is(
  (select row(etag, last_modified, failures)::text from sources.feed_state where feed_id = :'kr_id'),
  row('tag1', 'yesterday', 1)::text, 'a failure keeps the headers of the last good answer');
update content.posts set state = 'held' where post_id = (pg_temp.post('old')).post_id;
update content.posts set state = 'deleted', deleted_at = now()
where post_id = (pg_temp.post('oldest')).post_id;
select is(pg_temp.listed(:'m_id'), 'fresh', 'a held or deleted post leaves the News tab');
update content.posts set state = 'published', deleted_at = null
where post_id in ((pg_temp.post('old')).post_id, (pg_temp.post('oldest')).post_id);
select pg_temp.events() as n \gset before_
select is(pg_temp.sync(:'en_id', jsonb_build_array(pg_temp.item('en', 'only-en', 1),
    pg_temp.item('en', 'fresh', 1), pg_temp.item('en', 'oldest', 401))),
  '(1,2,0,0)', 'the first good read of the other: one new story, two known ones');
select is(pg_temp.shown(:'m_id'), '', 'and it announces no backlog either');
select is(pg_temp.posts(), 4, 'two languages of a story make one post');
select is(pg_temp.events() - :before_n, 1::bigint,
  'a second language emits no event: the only one is for the new story');

-- Versions and the primary one ----------------------------------------------------------------
select is(
  (select string_agg(v.language || '=' || v.headline, ',' order by v.language)
   from sources.article_versions v where v.article_id = (pg_temp.story('fresh')).article_id),
  'en=fresh en,lou=fresh lou', 'the story holds a version per language');
select is(
  row((pg_temp.story('fresh')).headline, (pg_temp.story('fresh')).url,
      (pg_temp.story('fresh')).language, (pg_temp.post('fresh')).content_language)::text,
  row('fresh lou', 'https://example.com/lou/fresh', 'lou', 'lou')::text,
  'the language seen first stays the primary one, in the old columns and on the post');
select is((pg_temp.post('only-en')).content_language, 'en', 'here that is the other language');
select is(
  (pg_temp.post('fresh')).subject_preview - 'published_at' #- '{versions,en,published_at}'
    #- '{versions,lou,published_at}',
  '{"headline": "fresh lou", "teaser": "Teaser lou", "section": "news",
    "url": "https://example.com/lou/fresh",
    "versions": {
      "lou": {"headline": "fresh lou", "teaser": "Teaser lou", "section_name": "Name lou",
              "url": "https://example.com/lou/fresh"},
      "en": {"headline": "fresh en", "teaser": "Teaser en", "section_name": "Name en",
             "url": "https://example.com/en/fresh"}}}'::jsonb,
  'the preview keeps today''s keys, from the primary version, and adds both versions');
select is(
  (select count(*)::integer from content.posts p where p.subject_preview::text like '%BODYTEXT%')
  + (select count(*)::integer from sources.articles a where to_jsonb(a)::text like '%BODYTEXT%')
  + (select count(*)::integer from sources.article_versions v
     where to_jsonb(v)::text like '%BODYTEXT%'),
  0, 'an article''s body is stored nowhere');
select is(
  pg_temp.as_account(:'m_id', format('select c.state from api.add_comment(%L, %L, %L) c',
    (pg_temp.post('fresh')).post_id, 'Nice piece', actors.actor_of(:'m_id'))),
  'published', 'a member comments on the story');
select is(
  pg_temp.as_account(:'o_id', format('select t.comment_count::text from api.get_post(%L) t',
    (select a.post_id from sources.article_versions v join sources.articles a using (article_id)
     where v.external_id = 'en:fresh'))),
  '1', 'whoever comes from the other language finds the same talk');

-- After the first read ----------------------------------------------------------------------
select is(pg_temp.sync(:'kr_id', jsonb_build_array(pg_temp.item('lou', 'today', 0),
    pg_temp.item('lou', 'late-find', 8), pg_temp.item('lou', 'only-en', 1),
    pg_temp.item('lou', 'fresh', 1), pg_temp.item('lou', 'old', 40),
    pg_temp.item('lou', 'oldest', 400))),
  '(2,1,3,0)', 'two new stories, one second language, three unchanged');
select is(pg_temp.shown(:'m_id'), 'today',
  'only the new story is announced: not the one older than 7 days, not the one the other feed '
  'brought in quietly');
select is(pg_temp.shown(:'m_id', 'actor', :'page_id'), 'today', 'also on the page''s own list');
update kernel.config set value = '30' where key = 'sources.announce_max_age_days';
select is(pg_temp.sync(:'kr_id', jsonb_build_array(pg_temp.item('lou', 'aged', 8))),
  '(1,0,0,0)', 'with the limit at 30 days');
select is(pg_temp.shown(:'m_id'), 'aged,today', 'a story of 8 days ago is announced');
update kernel.config set value = '7' where key = 'sources.announce_max_age_days';
select pg_temp.events() as n \gset before_
select is(pg_temp.sync(:'en_id', jsonb_build_array(pg_temp.item('en', 'today', 0),
    pg_temp.item('en', 'only-en', 1), pg_temp.item('en', 'fresh', 1),
    pg_temp.item('en', 'oldest', 401))),
  '(0,1,3,0)', 'the second language of an announced story joins it');
select is(row(pg_temp.posts(), pg_temp.events() - :before_n, pg_temp.shown(:'m_id'))::text,
  row(7, 0, 'aged,today')::text, 'with no post, no event and no second place in the timeline');

-- Changed, moved and replaced -----------------------------------------------------------------
select is(pg_temp.sync(:'en_id', jsonb_build_array(
    pg_temp.item('en', 'today', 0, '{"slug": "today-moved", "url": "https://example.com/en/moved"}'))),
  '(0,1,0,0)', 'the same id under a new slug is the same story');
select is(
  row((pg_temp.post('today')).subject_preview #>> '{versions,en,url}',
      (pg_temp.post('today')).subject_preview #>> '{versions,en,headline}',
      (pg_temp.post('today')).subject_preview ->> 'url', pg_temp.posts())::text,
  row('https://example.com/en/moved', 'today en', 'https://example.com/lou/today', 7)::text,
  'only that version''s link changes');
select is(pg_temp.sync(:'kr_id', jsonb_build_array(
    pg_temp.item('lou', 'today', 0, '{"external_id": "lou:again", "headline": "today again"}'))),
  '(0,1,0,0)', 'a new id on a slug the language already has replaces that version');
select is(
  row((select v.external_id from sources.article_versions v
       where v.article_id = (pg_temp.story('today')).article_id and v.language = 'lou'),
      (pg_temp.post('today')).subject_preview ->> 'headline',
      pg_temp.posts(), pg_temp.events() - :before_n)::text,
  row('lou:again', 'today again', 7, 0)::text, 'in place: no new post, nothing announced');
select is(pg_temp.sync(:'kr_id', jsonb_build_array(
    pg_temp.item('lou', 'old', 0, '{"external_id": "lou:reused", "headline": "reused lou"}'))),
  '(1,0,0,0)', 'a new id on the slug of a story more than 30 days older is a story of its own');
select is(
  (select row(a.pair_key, a.pair_number, a.headline, v.language)::text
   from sources.article_versions v join sources.articles a using (article_id)
   where v.external_id = 'lou:reused'),
  row('news/old', 2, 'reused lou', 'lou')::text, 'the second one with that key');
select is((pg_temp.story('old')).headline, 'old lou', 'and the old story keeps its own words');
select is(pg_temp.sync(:'kr_id', jsonb_build_array(
    pg_temp.item('lou', 'old', 0, '{"external_id": "lou:reused", "headline": "reused lou"}'))),
  '(0,0,1,0)', 'the next read finds it by its id');
select a.article_id as id, a.post_id from sources.article_versions v
join sources.articles a using (article_id) where v.external_id = 'lou:reused' \gset reused_
delete from sources.articles where article_id = :'reused_id';
delete from content.posts where post_id = :'reused_post_id';

-- Malformed items ---------------------------------------------------------------------------
select is(pg_temp.sync(:'kr_id', jsonb_build_array(
    pg_temp.item('lou', 'x1', 0) - 'external_id', pg_temp.item('lou', 'x2', 0) - 'headline',
    pg_temp.item('lou', 'x3', 0) - 'url', pg_temp.item('lou', 'x4', 0, '{"url": "javascript:x"}'),
    pg_temp.item('lou', 'x5', 0, '{"published_at": "not a date"}'), '"text"'::jsonb,
    pg_temp.item('lou', 'good', 9, '{"image_url": "ftp://bad"}'))),
  '(1,0,0,6)', 'items that can''t be used are skipped and counted, the good one goes in');
select is((pg_temp.story('good')).image_url, null, 'without its bad picture link');
select is(pg_temp.sync(:'kr_id', jsonb_build_array(
    pg_temp.item('lou', 'future', -3))), '(1,0,0,0)', 'a story dated in three days');
select is((pg_temp.story('future')).published_at, now(), 'counts from the day it was seen');

-- Gone and withdrawn ------------------------------------------------------------------------
-- Twenty of 23 stories in the window: the older three are only out of sight.
select pg_temp.feed('recipes', 'en', 'recipe') as id \gset win_
select pg_temp.as_server(format($$select sources.switch_feed(%L, 'active')$$, :'win_id')) \g /dev/null
create function pg_temp.window_read(feed uuid, stories integer) returns text
language sql as $$
  select pg_temp.sync(feed, (select jsonb_agg(pg_temp.item('en', 'dish' || i, 10 + i))
                             from generate_series(1, stories) i))
$$;
select is(pg_temp.window_read(:'win_id', 23), '(23,0,0,0)', '23 stories stored');
select is(pg_temp.window_read(:'win_id', 20) || pg_temp.window_read(:'win_id', 20),
  '(0,0,20,0)(0,0,20,0)', 'then two reads of the newest 20');
select is(
  (select row(count(*), max(v.missed_reads), count(a.withdrawn_at))::text
   from sources.article_versions v join sources.articles a using (article_id)
   where v.feed_id = :'win_id'),
  row(23, 0, 0)::text, 'withdraw nothing');
delete from sources.articles where section = 'recipe';

-- A section of its own: aa and bb announced (aa in two languages), cc quiet, zz the oldest.
select pg_temp.feed('press-en', 'en', 'press') as id \gset pen_
select pg_temp.feed('press-fr', 'fr', 'press') as id \gset pfr_
update sources.feeds set state = 'active' where section_code = 'press';
create function pg_temp.press(lang text, variadic slugs text[]) returns text
language sql as $$
  select pg_temp.sync(f.feed_id, (
    select jsonb_agg(pg_temp.item(lang, s, case s when 'cc' then 20 when 'zz' then 30 else 1 end))
    from unnest(slugs) s))
  from sources.feeds f where f.section_code = 'press' and f.language = lang
$$;
create function pg_temp.missed(lang text, slug text) returns integer
language sql as $$
  select v.missed_reads from sources.article_versions v where v.external_id = lang || ':' || slug
$$;
select pg_temp.press('fr', 'zz') \g /dev/null
select pg_temp.press('en', 'zz') \g /dev/null
select pg_temp.press('en', 'aa', 'bb', 'cc', 'zz') \g /dev/null
select pg_temp.press('fr', 'aa', 'zz') \g /dev/null
select is(pg_temp.shown(:'m_id'), 'aa,aged,bb,future,today', 'the start: aa and bb are announced');
select pg_temp.as_account(:'m_id', format('select c.state from api.add_comment(%L, %L, %L) c',
  (pg_temp.post('bb', 'press')).post_id, 'Still here', actors.actor_of(:'m_id'))) \g /dev/null

select is(pg_temp.press('en', 'zz'), '(0,0,1,0)', 'a read without aa, bb and cc');
select is(row(pg_temp.missed('en', 'bb'), (pg_temp.story('bb', 'press')).withdrawn_at,
              pg_temp.shown(:'m_id'))::text,
  row(1, null::timestamptz, 'aa,aged,bb,future,today')::text, 'one such read withdraws nothing');
select pg_temp.sync(:'pen_id', '[]', ', not_modified => true') \g /dev/null
select pg_temp.sync(:'pen_id', '[]', $$, 'fetch:timeout'$$) \g /dev/null
select is(pg_temp.missed('en', 'bb'), 1, '"not modified" and a failure don''t count');
select pg_temp.sync(:'pen_id', jsonb_build_array(pg_temp.item('en', 'zz', 30),
  pg_temp.item('en', 'nameless', 0, '{"external_id": " "}'))) \g /dev/null
select is(pg_temp.missed('en', 'bb'), 1, 'nor does a read with an item that has no id');
select is(pg_temp.sync(:'pen_id', jsonb_build_array(pg_temp.item('en', 'zz', 30), '{}'::jsonb)),
  '(0,0,1,1)', 'an empty item is skipped');
select is(pg_temp.missed('en', 'bb'), 1, 'and that read counts nothing as missing');
select is(pg_temp.sync(:'pen_id', jsonb_build_array(pg_temp.item('en', 'zz', 30),
    '{"external_id": "en:bb"}'::jsonb)),
  '(0,0,1,1)', 'an item with an id alone is skipped');
select is(pg_temp.missed('en', 'bb'), 0, 'but bb was seen');
select is(pg_temp.press('en', 'bb', 'zz'), '(0,0,2,0)', 'bb is back');
select is(pg_temp.press('en', 'zz'), '(0,0,1,0)', 'and gone again');
select is(
  row(pg_temp.missed('en', 'bb'), (pg_temp.story('bb', 'press')).withdrawn_at is null,
      (pg_temp.story('cc', 'press')).withdrawn_at is null)::text,
  row(1, true, false)::text, 'the two reads must be in a row: cc is withdrawn, bb not yet');
select pg_temp.events() as n \gset before_
select is(pg_temp.press('en', 'zz'), '(0,0,1,0)', 'a second read in a row without bb');
select is(pg_temp.shown(:'m_id'), 'aa,aged,future,today', 'bb leaves the timeline');
select is(pg_temp.listed(:'m_id'), 'aa,aged,fresh,future,good,late-find,old,oldest,only-en,today,zz',
  'bb and cc leave the News tab; aa stays, because its other language is still there');
select is(
  row((pg_temp.post('aa', 'press')).subject_preview -> 'versions' ? 'en',
      (pg_temp.post('aa', 'press')).subject_preview -> 'versions' ? 'fr')::text,
  row(false, true)::text, 'aa no longer offers the version that is gone');
select is(
  pg_temp.as_account(:'m_id', format('select t.comment_count::text from api.get_post(%L) t',
    (pg_temp.post('bb', 'press')).post_id)),
  '1', 'a withdrawn story''s post still opens, with its comments');
select is(
  (select string_agg(e.event_type || (e.payload ->> 'article_id'), ',')
   from kernel.domain_events e
   where e.event_type = 'article.withdrawn'
     and e.payload ->> 'article_id' = (pg_temp.story('bb', 'press')).article_id::text),
  'article.withdrawn' || (pg_temp.story('bb', 'press')).article_id, 'one event says so, by id');
select is(pg_temp.missed('en', 'zz'), 0, 'the only item left never counts as gone');
select is(pg_temp.press('en', 'aa'), '(0,1,0,0)', 'a read whose oldest item is newer than zz');
select is(pg_temp.missed('en', 'zz'), 0, 'doesn''t count the older zz as gone');

select is(pg_temp.press('en', 'aa', 'bb', 'cc', 'zz'), '(0,2,2,0)', 'bb and cc return');
select is(
  row((pg_temp.post('bb', 'press')).in_feed, (pg_temp.post('cc', 'press')).in_feed,
      (pg_temp.story('bb', 'press')).withdrawn_at, pg_temp.shown(:'m_id'))::text,
  row(true, false, null::timestamptz, 'aa,aged,bb,future,today')::text,
  'bb gets its place back, and cc stays out of the timeline as before');

-- The answer's headers wait until a missing story is settled --------------------------------
create function pg_temp.tagged(slugs text[], tag text) returns text
language sql as $$
  select pg_temp.sync(f.feed_id,
    (select jsonb_agg(pg_temp.item('en', s, case s when 'zz' then 30 else 1 end))
     from unnest(slugs) s),
    format($e$, etag => %L, last_modified => 'then'$e$, tag))
  from sources.feeds f where f.section_code = 'press' and f.language = 'en'
$$;
create function pg_temp.kept() returns text
language sql as $$
  select row(st.etag, st.last_modified)::text
  from sources.feed_state st join sources.feeds f using (feed_id)
  where f.section_code = 'press' and f.language = 'en'
$$;
select pg_temp.tagged('{aa,bb,cc,zz}', 'all') \g /dev/null
select is(pg_temp.kept(), row('all', 'then')::text, 'a read that misses nothing keeps its headers');
select pg_temp.tagged('{aa,cc,zz}', 'less') \g /dev/null
select is(pg_temp.kept(), row(null::text, null::text)::text,
  'one that newly misses a story keeps none, so that the next is full, not "not modified"');
select pg_temp.tagged('{aa,cc,zz}', 'less') \g /dev/null
select is(pg_temp.kept() || ((pg_temp.story('bb', 'press')).withdrawn_at is not null),
  row('less', 'then')::text || 'true', 'the next withdraws it and keeps them again');

-- The primary version is gone, another is still there ---------------------------------------
create function pg_temp.main(slug text) returns text
language sql as $$
  select row(s.language, s.headline, s.url, p.content_language, p.subject_preview ->> 'headline',
             p.subject_preview ->> 'url',
             (select string_agg(k, '+' order by k)
              from jsonb_object_keys(p.subject_preview -> 'versions') k))::text
  from pg_temp.story(slug, 'press') s, pg_temp.post(slug, 'press') p
$$;
select pg_temp.press('en', 'aa', 'zz') \g /dev/null
select is(pg_temp.main('aa'), row('fr', 'aa fr', 'https://example.com/fr/aa', 'fr', 'aa fr',
  'https://example.com/fr/aa', 'en+fr')::text, 'aa opens the version that was left when the other went, above');
select pg_temp.press('fr', 'zz') from generate_series(1, 2) \g /dev/null
select is(pg_temp.main('aa'), row('en', 'aa en', 'https://example.com/en/aa', 'en', 'aa en',
  'https://example.com/en/aa', 'en')::text,
  'once that is gone, the article, the preview and the post''s language are the other one''s');
select is((pg_temp.story('aa', 'press')).withdrawn_at, null, 'the story stays');
select pg_temp.press('fr', 'aa', 'zz') \g /dev/null
select is(pg_temp.main('aa'), row('en', 'aa en', 'https://example.com/en/aa', 'en', 'aa en',
  'https://example.com/en/aa', 'en+fr')::text, 'that one comes back as a second language');
select pg_temp.press(l, 'zz') from unnest(array['fr', 'fr', 'en', 'en']) l \g /dev/null
select is((pg_temp.story('aa', 'press')).withdrawn_at is not null, true, 'both gone: withdrawn');
select pg_temp.press('fr', 'aa', 'zz') \g /dev/null
select is(pg_temp.main('aa') || ((pg_temp.story('aa', 'press')).withdrawn_at is null),
  row('fr', 'aa fr', 'https://example.com/fr/aa', 'fr', 'aa fr', 'https://example.com/fr/aa',
      'fr')::text || 'true', 'a story that returns in one language opens that one');

-- Feeds that never announce, items without a slug, and one id in two feeds ---------------------
select pg_temp.feed('podcast', 'en', 'podcast', $$, 'rss', false$$) as id \gset pod_
select pg_temp.feed('music', 'en', 'music') as id \gset mus_
update sources.feeds set state = 'active' where section_code in ('podcast', 'music');
select pg_temp.sync(f, '[]') from unnest(array[:'pod_id'::uuid, :'mus_id']) f \g /dev/null
select is(pg_temp.sync(:'pod_id', jsonb_build_array(pg_temp.item('en', 'episode', 0) - 'slug')),
  '(1,0,0,0)', 'a feed that doesn''t announce brings a new story');
select is((pg_temp.post('en:episode', 'podcast')).in_feed, false,
  'quietly; without a slug its key is its id');
select is(pg_temp.sync(:'mus_id', jsonb_build_array(pg_temp.item('en', 'episode', 0),
    pg_temp.item('en', 'twin', 0),
    pg_temp.item('en', 'twin', 0, '{"external_id": "en:twin2", "author": "Writer"}'))),
  '(3,0,0,0)', 'an id another feed uses, and two items of one read with the same slug, are stories '
  'of their own');
select is(pg_temp.sync(:'mus_id', jsonb_build_array(pg_temp.item('en', 'episode', 0),
    pg_temp.item('en', 'twin', 0),
    pg_temp.item('en', 'twin', 0, '{"external_id": "en:twin2", "author": "Writer"}'))),
  '(0,0,3,0)', 'and stay so');

-- Changing a feed -----------------------------------------------------------------------------
select is(pg_temp.feed('news-kr2', 'lou', 'news', $$, 'jou_jordi'$$), :'kr_id'::uuid,
  'registering a section and language again changes that feed');
select is(
  (select row(f.state, f.feed_url, st.etag, st.backfilled_at)::text
   from sources.feeds f join sources.feed_state st using (feed_id) where f.feed_id = :'kr_id'),
  row('active', 'https://example.com/news-kr2', null::text, null::timestamptz)::text,
  'it stays on, and its new address starts again');
select sources.register_feed('jou_jordi', 'https://example.com/news-kr2', 'lou', 'news',
  'New name', 'jou_jordi') \g /dev/null
select is((pg_temp.post('fresh')).subject_preview #>> '{versions,lou,section_name}', 'New name',
  'a section''s new name reaches its stories');

-- One miss keeps every read a full one until it is settled ------------------------------------
select pg_temp.feed('tags', 'en', 'tags') \g /dev/null
update sources.feeds set state = 'active' where section_code = 'tags';
-- One read with a tag: how often it has lacked gg, and the tag kept.
create function pg_temp.tag_read(tag text, variadic items jsonb[]) returns text
language sql as $$
  select pg_temp.sync(f.feed_id, to_jsonb(items), format(', etag => %L', tag))
  from sources.feeds f where f.section_code = 'tags';
  select v.missed_reads || ' ' || coalesce(st.etag, 'none')
  from sources.article_versions v join sources.feed_state st using (feed_id)
  where v.external_id = 'en:gg'
$$;
select pg_temp.item('en', 'new', 1) as new, pg_temp.item('en', 'gg', 5) as gg,
  pg_temp.item('en', 'base', 30) as base \gset i_
select is(pg_temp.tag_read('t1', :'i_new', :'i_gg', :'i_base'), '0 t1', 'nothing is missing');
select is(pg_temp.tag_read('t2', :'i_new', :'i_base'), '1 none', 'gg is missing: no headers kept');
select is(pg_temp.tag_read('t3', :'i_new', :'i_base', '{}'), '1 none',
  'a read with an empty item settles nothing, so it keeps none either');
select is(pg_temp.tag_read('t3', :'i_new', :'i_base', '{}'), '1 none', 'however often it comes');
select is(pg_temp.tag_read('t4', :'i_new', :'i_base') ||
  ((pg_temp.story('gg', 'tags')).withdrawn_at is not null), '2 t4true',
  'the next good read withdraws gg and keeps its headers');
select is(pg_temp.tag_read('t5', :'i_new', :'i_gg', :'i_base'), '0 t5', 'gg is back');
select pg_temp.tag_read('t6', :'i_new', :'i_base') \g /dev/null
select is(pg_temp.tag_read('t7', :'i_new', :'i_gg', '{}'), '0 t7',
  'seen again beside an empty item: settled');
select pg_temp.tag_read('t8', :'i_new', :'i_base') \g /dev/null
select is(pg_temp.tag_read('t9', :'i_new'), '0 t9',
  'a page that no longer goes back to gg says nothing of it: settled, and gg stays');

-- A slug used again -----------------------------------------------------------------------------
select pg_temp.feed('lit-en', 'en', 'literature') \g /dev/null
select pg_temp.feed('lit-fr', 'fr', 'literature') \g /dev/null
update sources.feeds set state = 'active' where section_code = 'literature';
create function pg_temp.lit(lang text, variadic items jsonb[]) returns text
language sql as $$
  select pg_temp.sync(f.feed_id, to_jsonb(items)) from sources.feeds f
  where f.section_code = 'literature' and f.language = lang
$$;
-- An item with an id of its own.
create function pg_temp.use(lang text, slug text, id text, days numeric) returns jsonb
language sql as $$
  select pg_temp.item(lang, slug, days,
    jsonb_build_object('external_id', lang || ':' || slug || id, 'headline', id || ' ' || lang))
$$;
-- Every story of a slug: its number and its versions.
create function pg_temp.uses(slug text) returns text
language sql as $$
  select string_agg(t.line, ' | ' order by t.pair_number) from (
    select a.pair_number,
      a.pair_number || ': ' || string_agg(v.headline, ', ' order by v.language) as line
    from sources.articles a join sources.article_versions v using (article_id)
    where a.pair_key = 'literature/' || slug group by a.article_id) t
$$;
select is(pg_temp.lit('fr', pg_temp.use('fr', s, 'old', 400)), '(1,0,0,0)',
  s || ', only in one language')
from unnest(array['fr-last', 'fr-first']) s;
select is(pg_temp.lit('en', pg_temp.use('en', 'fr-last', 'new', 1)), '(0,1,0,0)',
  'a year later the slug comes back in the language the story lacks: taken for its translation');
select is(pg_temp.lit('fr', pg_temp.use('fr', 'fr-last', 'new', 3)), '(0,1,0,0)', 'then in the first');
select is(pg_temp.uses('fr-last'), '1: new en, new fr',
  'which replaces its version there: the accepted cost, one story where there were two');
select is(pg_temp.lit('fr', pg_temp.use('fr', 'fr-first', 'new', 3)), '(1,0,0,0)',
  'the other way round: first the language that had it');
select is(pg_temp.lit('en', pg_temp.use('en', 'fr-first', 'new', 1)), '(0,1,0,0)', 'then the other');
select is(pg_temp.uses('fr-first'), '1: old fr | 2: new en, new fr', 'gives two stories');
select is(pg_temp.lit('en', pg_temp.use('en', 'fr-first', 'new', 1),
    pg_temp.use('en', 'fr-first', 'old', 401)), '(0,1,1,0)', 'an old item found late');
select is(pg_temp.uses('fr-first'), '1: old en, old fr | 2: new en, new fr',
  'joins the story of its own date, not the newest one');
select is(pg_temp.lit('fr', pg_temp.use('fr', 'fr-first', 'edge', 0) ||
    jsonb_build_object('published_at', now() + interval '1 hour')), '(0,1,0,0)',
  'an item with no usable date replaces the version in the newest story');
select is(pg_temp.uses('fr-first'), '1: old en, old fr | 2: new en, edge fr', 'and no other');

-- A translation that comes months after the first language.
select pg_temp.lit('fr', pg_temp.use('fr', 'late', 'old', 90)) \g /dev/null
select is(
  pg_temp.as_account(:'m_id', format('select c.state from api.add_comment(%L, %L, %L) c',
    (pg_temp.post('late', 'literature')).post_id, 'Early talk', actors.actor_of(:'m_id'))),
  'published', 'a member comments on a story in one language');
select pg_temp.events() as n, pg_temp.posts() as posts, pg_temp.shown(:'m_id') as shown \gset late_
select is(pg_temp.lit('en', pg_temp.use('en', 'late', 'new', 1)), '(0,1,0,0)',
  'its translation, dated 89 days later, is no new story');
select is(pg_temp.uses('late'), '1: new en, old fr', 'it joins the first language');
select is(
  row(pg_temp.events() - :late_n, pg_temp.posts() - :late_posts, pg_temp.shown(:'m_id'))::text,
  row(0, 0, :'late_shown')::text, 'quietly: no event, no post, nothing new in the timeline');
select is(
  pg_temp.as_account(:'o_id', format('select t.comment_count::text from api.get_post(%L) t',
    (select a.post_id from sources.article_versions v join sources.articles a using (article_id)
     where v.external_id = 'en:latenew'))),
  '1', 'and whoever reads the translation finds the first language''s comments');
-- Each version keeps its own date, so either language's item can be replaced after that.
select is(pg_temp.lit('fr', pg_temp.use('fr', 'late', 'again', 90)), '(0,1,0,0)',
  'the first language''s item, replaced by a new one of its date, is still that story');
select is(pg_temp.uses('late'), '1: new en, again fr', 'the late translation moved nothing');
select is(pg_temp.lit('en', pg_temp.use('en', 'late', 'again', 1)), '(0,1,0,0)',
  'and so is the translation''s, replaced');
select pg_temp.lit('fr', pg_temp.use('fr', 'early', 'old', 1)) \g /dev/null
select is(pg_temp.lit('en', pg_temp.use('en', 'early', 'old', 200)), '(0,1,0,0)',
  'a translation dated 199 days before the first language joins it too');
select is(pg_temp.lit('en', pg_temp.use('en', 'early', 'again', 200)), '(0,1,0,0)',
  'replaced by a new one of its date, it is still that story');
select is(pg_temp.lit('fr', pg_temp.use('fr', 'early', 'again', 1)), '(0,1,0,0)',
  'and so is the first language''s');
select is(pg_temp.uses('late') || ' / ' || pg_temp.uses('early'),
  '1: again en, again fr / 1: again en, again fr', 'one story each');
select is(pg_temp.posts() - :late_posts, 1, 'and one post each');
select pg_temp.lit('fr', pg_temp.use('fr', 'left', 'old', 90)) \g /dev/null
update sources.articles set withdrawn_at = now() where pair_key = 'literature/left';
select is(pg_temp.lit('en', pg_temp.use('en', 'left', 'new', 1)), '(1,0,0,0)',
  'a withdrawn story takes no translation from another time');
select is(pg_temp.uses('left'), '1: old fr | 2: new en', 'it is a story of its own');

-- The 30 days, for a slug used again in a language the story has.
select pg_temp.lit('fr', pg_temp.use('fr', 'in-30', 'old', 400),
  pg_temp.use('fr', 'over-30', 'old', 400)) \g /dev/null
select is(pg_temp.lit('fr', pg_temp.use('fr', 'in-30', 'new', 370)), '(0,1,0,0)',
  'the slug again in the same language 30 days later: a new version of the story');
select is(pg_temp.uses('in-30'), '1: new fr', 'in its place');
select is(pg_temp.lit('fr', pg_temp.use('fr', 'over-30', 'new', 369.99)), '(1,0,0,0)',
  'a little more than 30 days later: another story');
select is(pg_temp.uses('over-30'), '1: old fr | 2: new fr', 'beside the first');

-- Three languages, each gone or not --------------------------------------------------------------
select pg_temp.feed('trio-' || l, l, 'trio') from unnest(array['lou', 'en', 'fr']) l \g /dev/null
update sources.feeds set state = 'active' where section_code = 'trio';
-- Reads in turn, 'lou+' with the story and 'lou-' without: then what its post opens and offers.
create function pg_temp.trio(variadic reads text[]) returns text
language plpgsql as $$
declare
  r text;
  l text;
begin
  foreach r in array reads loop
    l := rtrim(r, '+-');
    perform pg_temp.sync(f.feed_id, case when r like '%+'
        then jsonb_build_array(pg_temp.item(l, 'tt', 1), pg_temp.item(l, 'zz', 30))
        else jsonb_build_array(pg_temp.item(l, 'zz', 30)) end)
    from sources.feeds f where f.section_code = 'trio' and f.language = l;
  end loop;
  return (
    select concat_ws(' ', s.language, p.content_language, p.subject_preview ->> 'headline',
      (select string_agg(k, '+' order by k) from jsonb_object_keys(p.subject_preview -> 'versions') k),
      case when s.withdrawn_at is not null then 'withdrawn' end)
    from pg_temp.story('tt', 'trio') s, pg_temp.post('tt', 'trio') p);
end $$;
select is(pg_temp.trio('lou+', 'en+', 'fr+'), 'lou lou tt lou en+fr+lou', 'a story in three languages');
select is(pg_temp.trio('en-', 'lou-'), 'lou lou tt lou en+fr+lou', 'two of them at one miss');
select is(pg_temp.trio('lou-'), 'en en tt en en+fr',
  'the primary one gone: one at one miss still counts as there');
select is(pg_temp.trio('en-'), 'fr fr tt fr fr', 'that one gone too: the last one');
select is(pg_temp.trio('fr-', 'lou+'), 'fr fr tt fr fr+lou',
  'one is back while the last is at one miss');
select is(pg_temp.trio('fr-'), 'lou lou tt lou lou', 'and takes its place, not the one long gone');
select is(pg_temp.trio('lou-', 'lou-'), 'lou lou tt lou en+fr+lou withdrawn', 'none left: withdrawn');
select is(pg_temp.trio('en+'), 'en en tt en en', 'the return of one brings the story back in it');

-- The old path or feeds, never both ---------------------------------------------------------------
select sources.register_source('both', actors.upsert_organization('both', 'both', 'Both',
  organization_type => 'media'), 'rss', '{"content_language": "en"}') \g /dev/null
select sources.register_feed('both', 'https://example.com/both', 'en', 'news', 'Name') as id \gset both_
create function pg_temp.old_path(id text) returns text
language sql as $$
  select pg_temp.as_server(format(
    'select row(i.ingested, i.updated, i.unchanged, i.skipped)::text
     from sources.ingest_articles(%L, %L) i', 'both', jsonb_build_array(jsonb_build_object(
       'external_id', id, 'headline', id, 'url', 'https://example.com/' || id))))
$$;
create function pg_temp.switch(feed uuid, state text) returns text
language sql as $$
  select pg_temp.as_server(format('select sources.switch_feed(%L, %L)::text', feed, state))
$$;
create function pg_temp.both() returns text
language sql as $$
  select string_agg(a.headline, ',' order by a.headline) from sources.articles a
  where a.source_key = 'both'
$$;
select is(pg_temp.old_path('plain'), '(1,0,0,0)', 'with its feeds paused, a source''s old path works');
select is(pg_temp.switch(:'both_id', 'active'), 'kv:has_old_articles',
  'no feed goes on while an article of the old path is there');
select is(pg_temp.switch(:'both_id', 'paused'), '', 'it can always be paused');
delete from sources.articles where source_key = 'both';
select is(pg_temp.switch(:'both_id', 'active'), '', 'without old articles it goes on');
select is(pg_temp.old_path('plain'), '(0,0,0,0)', 'and at once the old path stores nothing');
select is(pg_temp.both(), null, 'not even before the feed''s first read');
select is(pg_temp.sync(:'both_id', jsonb_build_array(pg_temp.item('en', 'story', 1))), '(1,0,0,0)',
  'the feed brings a story');
select is(pg_temp.switch(:'both_id', 'paused'), '', 'paused again');
select is(pg_temp.old_path('en:story') || pg_temp.old_path('plain'), '(0,0,0,0)(0,0,0,0)',
  'the old path stays off, since the source has a feed''s story');
select is(pg_temp.both(), 'story en', 'which is still its only one, as the feed left it');
select is(pg_temp.as_server($$select api.sync_source('both', '[]')::text$$), '(0,0,0,0)',
  'and the old sync is a good run that changes nothing');

select * from finish();
rollback;

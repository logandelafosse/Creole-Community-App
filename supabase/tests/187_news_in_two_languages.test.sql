-- What the News tab reads to show either language (0165): list_articles' versions, and
-- list_article_sections' names per language, order, and live sections only. Who may read a
-- story is as before. All text is an English placeholder, also in other languages.
begin;
select plan(27);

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

-- 'old' is nine days old, so that a read without the others makes them gone; the rest are one.
create function pg_temp.item(lang text, slug text) returns jsonb
language sql as $$
  select jsonb_build_object('external_id', lang || ':' || slug, 'slug', slug,
    'headline', slug || ' ' || lang, 'teaser', 'Teaser ' || lang,
    'url', 'https://example.com/' || lang || '/' || slug,
    'image_url', 'https://example.com/' || lang || '.jpg',
    'published_at', '2026-12-10T12:00:00Z'::timestamptz - case slug when 'old' then 9 else 1 end * interval '1 day')
$$;
-- One read of a source's feed for a language and section.
create function pg_temp.read(source text, lang text, section text, items jsonb) returns text
language sql as $$
  select row(s.ingested, s.updated, s.unchanged, s.skipped)::text
  from sources.feeds f cross join lateral api.sync_feed(f.feed_id, items) s
  where f.source_key = source and f.language = lang and f.section_code = section
$$;
-- One of the test source, with these stories.
create function pg_temp.sync(lang text, section text, variadic slugs text[]) returns text
language sql as $$
  select pg_temp.read('test_news', lang, section,
    (select jsonb_agg(pg_temp.item(lang, u.slug)) from unnest(slugs) u (slug)))
$$;
create function pg_temp.story(slug text) returns sources.articles
language sql as $$
  select a from sources.articles a
  where a.source_key = 'test_news' and split_part(a.pair_key, '/', 2) = slug
$$;
-- A member's list, by slug; and one story's versions in it.
create function pg_temp.listed(account uuid) returns text
language sql as $$
  select pg_temp.as_account(account,
    $q$select coalesce(string_agg(split_part(t.headline, ' ', 1), ',' order by t.headline), '')
       from api.list_articles() t$q$)
$$;
create function pg_temp.versions(account uuid, slug text) returns jsonb
language sql as $$
  select pg_temp.as_account(account, format(
    'select t.versions::text from api.list_articles() t where t.article_id = %L',
    (pg_temp.story(slug)).article_id))::jsonb
$$;
create function pg_temp.languages(account uuid, slug text) returns text
language sql as $$
  select string_agg(k, '+' order by k) from jsonb_object_keys(pg_temp.versions(account, slug)) k
$$;
-- A member's sections in the order they come: code=name.
create function pg_temp.sections(account uuid) returns text
language sql as $$
  select pg_temp.as_account(account,
    $q$select coalesce(string_agg(t.section_code || '=' || t.name, ',' order by t.ordinality), '')
       from api.list_article_sections() with ordinality t$q$)
$$;

select tests.make_member() as id \gset m_
select tests.make_member() as id \gset o_
select tests.make_account() as id \gset gate_
update kernel.config set value = '0' where key = 'feed.source_daily_cap';

select sources.register_source('test_news', actors.upsert_organization('test', 'news', 'Test News'),
  'rss', '{"content_language": "en"}') \g /dev/null
select page_actor_id as id from sources.sources where source_key = 'test_news' \gset page_
-- Registered out of order: the position says where each section goes.
select sources.register_feed('test_news', 'https://example.com/f/' || l || '/' || c, l, c,
  initcap(c) || ' ' || l, 'rss', true, p)
from (values ('en', 'notices', 6), ('lou', 'notices', 5), ('en', 'reviews', 4), ('lou', 'reviews', 3),
             ('en', 'news', 2), ('lou', 'news', 1), ('en', 'music', 7)) x (l, c, p) \g /dev/null
select sources.switch_feed(feed_id, 'active') from sources.feeds
where source_key = 'test_news' \g /dev/null

-- Who may call them ---------------------------------------------------------------------------
select is(
  (select string_agg(p.proname || ':' || r.rolname, ',' order by p.proname, r.rolname)
   from pg_catalog.pg_proc p cross join pg_catalog.pg_roles r
   where p.oid in ('api.list_articles(text,text)'::regprocedure,
                   'api.list_article_sections()'::regprocedure)
     and r.rolname in ('anon', 'authenticated', 'service_role')
     and has_function_privilege(r.oid, p.oid, 'execute')),
  'list_article_sections:authenticated,list_article_sections:service_role,'
  'list_articles:authenticated,list_articles:service_role',
  'signed-in members and the server may call them, visitors may not');
select matches(pg_temp.as_account(null, 'select count(*) from api.list_articles()'),
  'permission denied', 'a visitor who calls list_articles is refused');
select matches(pg_temp.as_account(null, 'select count(*) from api.list_article_sections()'),
  'permission denied', 'and one who calls list_article_sections');
select is(pg_temp.listed(:'gate_id') || ' ' || pg_temp.sections(:'gate_id'),
  'kv:not_active kv:not_active', 'an account at the gate is refused by both');

-- Sections with no story ------------------------------------------------------------------------
select is(pg_temp.sections(:'m_id'), '', 'no story yet: no section');

-- Versions --------------------------------------------------------------------------------------
select pg_temp.sync('en', 'news', 'both', 'single', 'old') \g /dev/null
select pg_temp.sync('lou', 'news', 'both', 'old') \g /dev/null
select is(
  pg_temp.as_account(:'m_id', $$select string_agg(k, ',' order by n)
    from api.list_articles() t, json_object_keys(row_to_json(t)) with ordinality k (k, n)
    where t.headline = 'both en'$$),
  'article_id,post_id,source_key,headline,teaser,author,published_at,image_url,section_code,url,'
  'next_cursor,versions', 'the old columns are as they were, and versions comes last');
select is(
  pg_temp.as_account(:'m_id', $$select row(t.headline, t.teaser, t.url, t.image_url, t.section_code)::text
    from api.list_articles() t where t.headline like 'both%'$$),
  row('both en', 'Teaser en', 'https://example.com/en/both', 'https://example.com/en.jpg',
      'news')::text, 'the old columns still hold the primary version, once per story');
select is(pg_temp.versions(:'m_id', 'both') -> 'lou', jsonb_build_object(
    'headline', 'both lou', 'teaser', 'Teaser lou', 'url', 'https://example.com/lou/both',
    'image_url', 'https://example.com/lou.jpg',
    'published_at', '2026-12-09T12:00:00Z'::timestamptz, 'section_name', 'News lou'),
  'a version holds what a card needs in its language');
select is(pg_temp.languages(:'m_id', 'both'), 'en+lou', 'a story has every version it is printed in');
select is(pg_temp.languages(:'m_id', 'single'), 'en', 'a story in one language has one');
select is(pg_temp.versions(:'m_id', 'both'),
  (select p.subject_preview -> 'versions' from content.posts p
   where p.post_id = (pg_temp.story('both')).post_id), 'the same as in the preview of its post');

-- Two full reads without it, and the version is gone; both gone, and so is the story.
select pg_temp.sync('lou', 'news', 'old') from generate_series(1, 2) \g /dev/null
select is(pg_temp.languages(:'m_id', 'both'), 'en', 'a version that is gone is left out');
select is(pg_temp.listed(:'m_id'), 'both,old,single', 'its story stays');
select pg_temp.sync('en', 'news', 'single', 'old') from generate_series(1, 2) \g /dev/null
select is(pg_temp.listed(:'m_id'), 'old,single', 'a withdrawn story is not listed');

-- Sections -------------------------------------------------------------------------------------
select pg_temp.sync('lou', 'notices', 'notice') \g /dev/null
select pg_temp.sync('en', 'reviews', 'review', 'review2') \g /dev/null
select is(pg_temp.sections(:'m_id'), 'news=News lou,reviews=Reviews lou,notices=Notices lou',
  'live sections in the publisher''s order; name is the first feed''s');
select is(
  pg_temp.as_account(:'m_id', $$select string_agg(row(t.section_code, t.names, t."position")::text, ' '
    order by t.ordinality) from api.list_article_sections() with ordinality t$$),
  (select string_agg(row(c, jsonb_build_object('en', initcap(c) || ' en', 'lou', initcap(c) || ' lou'),
                         p)::text, ' ' order by p)
   from (values ('news', 1), ('reviews', 3), ('notices', 5)) x (c, p)),
  'with its name in each language');
update sources.feeds set state = 'paused' where source_key = 'test_news';
select is(pg_temp.sections(:'m_id'), 'news=News lou,reviews=Reviews lou,notices=Notices lou',
  'a paused feed keeps the section, as it keeps its stories');

-- The same rules as the list on who sees a story ----------------------------------------------
insert into moderation.hidden_subjects (subject_type, subject_id)
values ('post', (pg_temp.story('review')).post_id);
select is(pg_temp.listed(:'m_id'), 'notice,old,review2,single',
  'a story whose post is held or hidden is not listed');
select is(pg_temp.sections(:'m_id'), 'news=News lou,reviews=Reviews lou,notices=Notices lou',
  'its section stays while it has another');
insert into moderation.hidden_subjects (subject_type, subject_id)
values ('post', (pg_temp.story('review2')).post_id);
select is(pg_temp.sections(:'m_id'), 'news=News lou,notices=Notices lou',
  'and goes with the last one');
select sources.withdraw_story((pg_temp.story('notice')).article_id) \g /dev/null
select is(pg_temp.sections(:'m_id'), 'news=News lou', 'as when the last one is withdrawn');

insert into graph.blocks (blocker_actor_id, blocked_actor_id)
values (actors.actor_of(:'o_id'), :'page_id');
select is(pg_temp.listed(:'o_id') || pg_temp.sections(:'o_id'), '',
  'a member who blocked the page reads none of its stories, nor its sections');
select is(pg_temp.listed(:'m_id'), 'old,single', 'others still do');

-- A second source: one row per code, named by the older source that has a story there.
select sources.register_source('test_two', actors.upsert_organization('test', 'two', 'Two'), 'rss',
  '{"content_language": "en"}') \g /dev/null
select sources.switch_feed(sources.register_feed('test_two', 'https://example.com/two/' || c, 'en', c,
  'Two ' || c, 'rss', true, p), 'active')
from (values ('news', 1), ('weather', 2)) x (c, p) \g /dev/null
select pg_temp.read('test_two', 'en', c, jsonb_build_array(jsonb_build_object('external_id', c,
  'headline', left(c, 1), 'url', 'https://example.com/' || c))) from unnest(array['news', 'weather']) c \g /dev/null
select is(pg_temp.sections(:'m_id'), 'news=News lou,weather=Two weather', 'one row per code');
update actors.actors set status = 'inactive' where actor_id = :'page_id';
select is(pg_temp.listed(:'m_id') || ' ' || pg_temp.sections(:'m_id'),
  'n,w news=Two news,weather=Two weather', 'an inactive page gives neither stories nor names');

-- At volume, a section reads its newest stories, not every post (as 102 checks for other lists):
-- 3,000 stories in two sections, among 6,000 posts.
select pg_temp.read('test_two', 'en', c, (
  select jsonb_agg(jsonb_build_object('external_id', c || i, 'headline', 'v' || i,
    'url', 'https://example.com/' || c || i,
    'published_at', '2026-12-01T00:00:00Z'::timestamptz - i * interval '1 hour'))
  from generate_series(1, 1500) i)) from unnest(array['news', 'weather']) c \g /dev/null
insert into content.posts (author_actor_id, account_id, text, content_language, created_at)
select actors.actor_of(:'m_id'), :'m_id', 'seed post', 'en',
  '2026-12-01T00:00:00Z'::timestamptz - i * interval '1 minute'
from generate_series(1, 3000) i;
analyze content.posts;
analyze sources.articles;
select pg_stat_get_xact_numscans('content.posts'::regclass) as n \gset before_
select is(pg_temp.sections(:'m_id'), 'news=Two news,weather=Two weather', 'the same sections at volume');
select is(pg_stat_get_xact_numscans('content.posts'::regclass) - :before_n, 0::bigint,
  'with no sequential scan of posts');

select * from finish();
rollback;

-- K73: sources bound to pages, what a changed article does to its post, list_articles,
-- get_subscribe_url, and the source cap counted by source page. Reading a feed is in 185.
begin;
select plan(38);

create function pg_temp.as_anon(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_anon();
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- One read, as the server, of a source's first feed of a section; the counts as text.
create function pg_temp.read(source text, section text, variadic items jsonb[]) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  select row(s.ingested, s.updated, s.unchanged, s.skipped)::text into result
  from (select f.feed_id from sources.feeds f
        where f.source_key = source and f.section_code = section
        order by f."position" limit 1) f, api.sync_feed(f.feed_id, to_jsonb(items)) s;
  perform tests.reset_role();
  return result;
end $$;

-- The headlines of a page of list_articles, newest first, or the error.
create function pg_temp.heads(account uuid, section text default null, cur text default null)
returns text
language sql as $$
  select tests.as_account(account, format(
    'select coalesce(string_agg(t.headline, '','' order by t.ordinality), '''')
     from api.list_articles(%L, %L) with ordinality t', section, cur))
$$;

create function pg_temp.item(id text, headline text, extra jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('external_id', id, 'headline', headline,
    'url', 'https://example.com/a/' || id, 'published_at', '2026-12-10T12:00:00Z') || extra
$$;

select tests.make_member() as id \gset m_
select tests.make_member() as id \gset o_
select tests.make_account() as id \gset gate_
select actors.actor_of(:'o_id') as id \gset oa_

-- Schema --------------------------------------------------------------------------------
select is(
  (select string_agg(column_name::text, ',' order by column_name::text)
   from information_schema.columns where table_schema = 'sources' and table_name = 'articles'),
  'article_id,author,created_at,external_id,headline,image_url,language,pair_key,'
  'pair_number,post_id,published_at,section,source_key,teaser,updated_at,url,withdrawn_at,withdrawn_in_feed',
  'articles hold metadata only: no column for the body');
select has_table('sources', 'sync_state', 'sync_state exists');
select is(
  (select row(s.kind, a.kind, p.claimed)::text
   from sources.sources s join actors.actors a on a.actor_id = s.page_actor_id
   join actors.pages p on p.actor_id = s.page_actor_id where s.source_key = 'jou_jordi'),
  row('rss', 'page', false)::text,
  'the Jou Jordi source is bound to an unclaimed organization page');
select col_not_null('sources', 'articles', c, 'every article came from a feed: it has a ' || c)
from unnest(array['pair_key', 'language']) c;
select (select page_actor_id from sources.sources where source_key = 'jou_jordi') as id \gset jj_
select throws_ok(
  format($$select sources.register_source('x', %L, 'rss', '{"content_language": "en"}')$$,
    :'oa_id'), 'kv:invalid', 'a source binds to a page, not a member');
select throws_ok(
  format($$select sources.register_source('x', %L, 'rss', '{}')$$,
    (select page_actor_id from sources.sources where source_key = 'jou_jordi')),
  'kv:invalid', 'a source names its default content language');

-- Privileges ------------------------------------------------------------------------------
select ok(
  not has_function_privilege('anon', 'api.list_articles(text,text)', 'execute')
  and not has_function_privilege('anon', 'api.get_subscribe_url()', 'execute'),
  'visitors who are not signed in cannot list articles or read the subscribe link');
select matches(
  pg_temp.as_anon($$select count(*)::text from api.list_articles(null, null)$$),
  'permission denied', 'an anon call to list_articles is refused');
select is(pg_temp.heads(:'gate_id'), 'kv:not_active', 'an account at the gate cannot list articles');

-- Three articles -------------------------------------------------------------------------------
-- As if each feed had its first read behind it, and whatever the date of a story, so that posts
-- are announced.
create function pg_temp.switch_on() returns void
language sql as $$
  update sources.feeds set state = 'active';
  update sources.feed_state set backfilled_at = now();
$$;
select pg_temp.switch_on();
update kernel.config set value = '36500' where key = 'sources.announce_max_age_days';
select is(pg_temp.read('jou_jordi', 'news', pg_temp.item('a1', 'Fish & chips <b>stay</b>'))
  || pg_temp.read('jou_jordi', 'music', pg_temp.item('a2', 'Two'))
  || pg_temp.read('jou_jordi', 'recipe', pg_temp.item('a3', 'Three')),
  '(1,0,0,0)(1,0,0,0)(1,0,0,0)', 'one article in each of three sections');
select is(
  (select count(*)::integer from sources.articles a
   join content.posts p on p.post_id = a.post_id
   where p.subject_type = 'article' and p.subject_id = a.article_id
     and p.author_actor_id = :'jj_id'), 3,
  'each article points at its post, from the source''s page, whose subject is the article');
select is((select headline from sources.articles where external_id = 'a1'),
  'Fish & chips <b>stay</b>', 'a headline is stored exactly as written');

-- A changed article -------------------------------------------------------------------------
select post_id as id from sources.articles where external_id = 'a2' \gset p2_
select coalesce(max(id), 0) as id from kernel.domain_events \gset ev_
select is(pg_temp.read('jou_jordi', 'music', pg_temp.item('a2', 'Two, revised',
    '{"teaser": "New teaser", "image_url": "https://example.com/j.jpg"}')),
  '(0,1,0,0)', 'a changed item counts as updated');
select is(
  (select row(a.headline, a.teaser, a.image_url, a.post_id)::text
   from sources.articles a where a.external_id = 'a2'),
  row('Two, revised', 'New teaser', 'https://example.com/j.jpg', :'p2_id'::uuid)::text,
  'the article row takes the new headline, teaser and image');
select is(
  (select row(p.subject_preview ->> 'headline', p.subject_preview ->> 'teaser',
              p.subject_preview ->> 'image_url')::text
   from content.posts p where p.post_id = :'p2_id'),
  row('Two, revised', 'New teaser', 'https://example.com/j.jpg')::text,
  'and its post''s preview is refreshed');
select is(
  (select count(*)::integer from content.posts
   where author_actor_id = :'jj_id' and subject_type = 'article'), 3,
  'without a second post');
select is(
  (select row(p.edited_at, p.screening_state, p.state)::text
   from content.posts p where p.post_id = :'p2_id'),
  row(null::timestamptz, 'skipped', 'published')::text,
  'a refresh is not a member edit: no edited_at, screening still skipped');
select is((select count(*)::integer from content.post_revisions where post_id = :'p2_id'), 0,
  'and no revision is kept');
select is(
  (select count(*)::integer from kernel.domain_events
   where id > :ev_id and event_type like 'post.%'),
  0, 'and no post event (post.edited or other) is emitted');

select is(pg_temp.read('jou_jordi', 'literature', pg_temp.item('d1', 'Gone', '{"teaser": "Before"}')),
  '(1,0,0,0)', 'one more article');
select post_id as id from sources.articles where external_id = 'd1' \gset pd_
update content.posts set state = 'deleted', deleted_at = now() where post_id = :'pd_id';
select is(pg_temp.read('jou_jordi', 'literature', pg_temp.item('d1', 'Gone', '{"teaser": "After"}')),
  '(0,1,0,0)', 'its change is counted');
select is(
  (select p.subject_preview ->> 'teaser' from content.posts p where p.post_id = :'pd_id'),
  'Before', 'but a deleted post is not refreshed');

-- The article's post is a post -----------------------------------------------------------
select post_id as id from sources.articles where external_id = 'a1' \gset p1_
select is(
  tests.as_account(:'m_id', format(
    'select c.state from api.add_comment(%L, %L, %L) c', :'p1_id', 'Nice piece',
    actors.actor_of(:'m_id'))),
  'published', 'a member comments on an article''s post');
select is(
  tests.as_account(:'m_id', format(
    $$select 'ok' from api.react('post', %L, 'like')$$, :'p1_id')),
  'ok', 'and reacts to it');
select is(
  tests.as_account(:'o_id', format(
    $$select row(t.comment_count, t.reaction_counts ->> 'like')::text
      from api.get_timeline('actor', %L) t where t.post_id = %L$$, :'jj_id', :'p1_id')),
  row(1, '1')::text, 'another member sees the comment and the reaction counted on it');

-- list_articles ----------------------------------------------------------------------------
update sources.articles set published_at = '2026-12-10T12:00:00Z'::timestamptz
  + (case external_id when 'a1' then 1 when 'a2' then 2 else 3 end) * interval '1 hour';
select is(pg_temp.heads(:'m_id'), 'Three,Two, revised,Fish & chips <b>stay</b>', 'newest first');
select is(pg_temp.heads(:'m_id', 'news'), 'Fish & chips <b>stay</b>', 'filtered by section code');
select is(pg_temp.heads(:'m_id', 'podcast'), '', 'an empty section is an empty page');
select is(
  tests.as_account(:'m_id', $$select string_agg(t.post_id::text || '/' || t.section_code, ',')
    from api.list_articles('news', null) t$$),
  :'p1_id' || '/news', 'an article carries its post id and section code');

select is(pg_temp.read('jou_jordi', 'press', variadic array(select pg_temp.item('c' || i, 'C' || i,
    jsonb_build_object('published_at', '2026-12-01T00:00:00Z'::timestamptz + i * interval '1 minute'))
  from generate_series(1, 20) i)), '(20,0,0,0)', 'twenty more');
select tests.as_account(:'m_id', $$select t.next_cursor from api.list_articles(null, null)
  with ordinality t order by t.ordinality desc limit 1$$) as c \gset cur_
select is(
  tests.as_account(:'m_id', $$select count(*)::text || '/' || count(t.next_cursor)::text
    from api.list_articles(null, null) t$$),
  '20/1', 'a page holds 20 and only its last row carries the cursor');
select is(pg_temp.heads(:'m_id', null, :'cur_c'), 'C3,C2,C1', 'the cursor gives the rest');
select is(pg_temp.heads(:'m_id', null, 'not a cursor!'), 'kv:invalid', 'a bad cursor is refused');

insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'p1_id');
select is(pg_temp.heads(:'m_id', 'news'), '',
  'an article whose post a moderator hid leaves the list');

-- Subscribe ----------------------------------------------------------------------------------
select is(tests.as_account(:'m_id', 'select coalesce(api.get_subscribe_url(), ''none'')'),
  'none', 'no subscribe link is set until K74, so members read null');

-- The source cap counts posts by source page ----------------------------------------------
select sources.register_source(k, actors.upsert_organization('test', k, 'Page ' || k),
  'rss', '{"content_language": "en"}') from unnest(array['test_one', 'test_two']) k \g /dev/null
select sources.register_feed(k, 'https://example.com/' || k, 'en', 'news', 'News')
from unnest(array['test_one', 'test_two']) k \g /dev/null
select pg_temp.switch_on();
select page_actor_id as id from sources.sources where source_key = 'test_one' \gset s1_
select page_actor_id as id from sources.sources where source_key = 'test_two' \gset s2_
select is(
  pg_temp.read('test_one', 'news', pg_temp.item('f1', 'F1'), pg_temp.item('f2', 'F2'),
    pg_temp.item('f3', 'F3'))
  || pg_temp.read('test_two', 'news', pg_temp.item('g1', 'G1'), pg_temp.item('g2', 'G2'),
    pg_temp.item('g3', 'G3')),
  '(3,0,0,0)(3,0,0,0)', 'two sources, three articles each');
update content.posts set created_at = '2026-12-16 09:00Z'::timestamptz + random() * interval '1 hour'
where author_actor_id in (:'s1_id', :'s2_id');
update kernel.config set value = '2' where key = 'feed.source_daily_cap';
select is(
  tests.as_account(:'m_id', format(
    $$select count(*) filter (where t.author_actor_id = %L) || '/'
          || count(*) filter (where t.author_actor_id = %L)
      from api.get_timeline('everyone') t$$, :'s1_id', :'s2_id')),
  '2/2', 'each source page is capped on its own');

select * from finish();
rollback;

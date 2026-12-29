-- K73: sources bound to pages, article metadata, one subject post per article,
-- list_articles, get_subscribe_url, and the source cap counted by source page.
begin;
select plan(50);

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

-- Ingest as the server; the counts as text, or the error.
create function pg_temp.ingest(source_key text, items jsonb) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  select row(i.ingested, i.updated, i.unchanged, i.skipped)::text into result
  from sources.ingest_articles(source_key, items) i;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- The headlines of a page of list_articles, newest first, or the error.
create function pg_temp.heads(account uuid, section text default null, cur text default null)
returns text
language sql as $$
  select pg_temp.as_account(account, format(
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
select is(
  (select count(*)::integer from jsonb_object_keys(
    (select config -> 'sections' from sources.sources where source_key = 'jou_jordi'))),
  6, 'its config maps the six section names to codes');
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
  not has_function_privilege('authenticated', 'sources.ingest_articles(text,jsonb)', 'execute')
  and not has_function_privilege('anon', 'sources.ingest_articles(text,jsonb)', 'execute')
  and has_function_privilege('service_role', 'sources.ingest_articles(text,jsonb)', 'execute'),
  'only the service role can ingest');
select matches(
  pg_temp.as_account(:'m_id', $$select (sources.ingest_articles('jou_jordi', '[]')).ingested::text$$),
  'permission denied', 'a member calling ingest_articles is refused');
select ok(
  not has_function_privilege('anon', 'api.list_articles(text,text)', 'execute')
  and not has_function_privilege('anon', 'api.get_subscribe_url()', 'execute'),
  'visitors who are not signed in cannot list articles or read the subscribe link');
select matches(
  pg_temp.as_anon($$select count(*)::text from api.list_articles(null, null)$$),
  'permission denied', 'an anon call to list_articles is refused');
select is(pg_temp.heads(:'gate_id'), 'kv:not_active', 'an account at the gate cannot list articles');

-- Ingest ---------------------------------------------------------------------------------
-- The source's own names for two sections, read from its config (data, not written here).
create function pg_temp.section_name(code text) returns text
language sql as $$
  select e.key from sources.sources s, jsonb_each_text(s.config -> 'sections') e
  where s.source_key = 'jou_jordi' and e.value = code
$$;
select is(pg_temp.ingest('jou_jordi', jsonb_build_array(
    pg_temp.item('a1', 'One', '{"teaser": "First", "author": "Writer", "body": "BODYTEXT full article",
      "content": "BODYTEXT again", "language": "en"}'::jsonb
      || jsonb_build_object('section', pg_temp.section_name('news'))),
    pg_temp.item('a2', 'Two', '{"section": "music", "image_url": "https://example.com/i.jpg"}'))),
  '(2,0,0,0)', 'two new items: two ingested');
select is(pg_temp.ingest('jou_jordi', jsonb_build_array(
    pg_temp.item('a1', 'One', '{"teaser": "First", "author": "Writer", "body": "BODYTEXT full article",
      "language": "en"}'::jsonb || jsonb_build_object('section', pg_temp.section_name('news'))),
    pg_temp.item('a2', 'Two', '{"section": "music", "image_url": "https://example.com/i.jpg"}'))),
  '(0,0,2,0)', 'the same items again: nothing new, nothing changed');
select is((select count(*)::integer from sources.articles where source_key = 'jou_jordi'), 2,
  'one article per external id');
select is(
  (select count(*)::integer from content.posts
   where author_actor_id = :'jj_id' and subject_type = 'article'), 2,
  'one post per article');
select is(
  (select count(*)::integer from sources.articles a
   join content.posts p on p.post_id = a.post_id
   where p.subject_type = 'article' and p.subject_id = a.article_id), 2,
  'each article points at its post, whose subject is the article');
select is(
  (select count(*)::integer from sources.articles a where to_jsonb(a)::text like '%BODYTEXT%')
  + (select count(*)::integer from content.posts p
     where p.author_actor_id = :'jj_id' and p.subject_preview::text like '%BODYTEXT%'),
  0, 'the article body is never stored, in the article or in the preview');
select is(
  (select row(a.section, a.teaser, a.author, p.content_language, p.subject_preview ->> 'headline',
              p.subject_preview ->> 'section', p.subject_preview ->> 'url')::text
   from sources.articles a join content.posts p on p.post_id = a.post_id where a.external_id = 'a1'),
  row('news', 'First', 'Writer', 'en', 'One', 'news', 'https://example.com/a/a1')::text,
  'a section name maps to its code; the item''s language maps through the source config');
select is(
  (select row(a.section, p.content_language)::text
   from sources.articles a join content.posts p on p.post_id = a.post_id where a.external_id = 'a2'),
  row('music', 'lou')::text,
  'a section code passes as is; with no language the source''s default applies');

-- A changed article -------------------------------------------------------------------------
select post_id as id from sources.articles where external_id = 'a2' \gset p2_
select coalesce(max(id), 0) as id from kernel.domain_events \gset ev_
select is(pg_temp.ingest('jou_jordi', jsonb_build_array(
    pg_temp.item('a2', 'Two, revised', '{"section": "music", "teaser": "New teaser",
      "image_url": "https://example.com/j.jpg"}'))),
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
   where author_actor_id = :'jj_id' and subject_type = 'article'), 2,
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

select is(pg_temp.ingest('jou_jordi', jsonb_build_array(pg_temp.item('d1', 'Gone', '{"teaser": "Before"}'))),
  '(1,0,0,0)', 'one more article');
select post_id as id from sources.articles where external_id = 'd1' \gset pd_
update content.posts set state = 'deleted', deleted_at = now() where post_id = :'pd_id';
select is(pg_temp.ingest('jou_jordi', jsonb_build_array(pg_temp.item('d1', 'Gone', '{"teaser": "After"}'))),
  '(0,1,0,0)', 'its change is counted');
select is(
  (select p.subject_preview ->> 'teaser' from content.posts p where p.post_id = :'pd_id'),
  'Before', 'but a deleted post is not refreshed');

-- Malformed items --------------------------------------------------------------------------
select is(pg_temp.ingest('jou_jordi', jsonb_build_array(
    jsonb_build_object('headline', 'No id', 'url', 'https://example.com/x'),
    jsonb_build_object('external_id', 'b2', 'url', 'https://example.com/x'),
    jsonb_build_object('external_id', 'b3', 'headline', 'No url'),
    jsonb_build_object('external_id', 'b4', 'headline', 'Bad url', 'url', 'javascript:alert(1)'),
    pg_temp.item('b5', 'Bad date', '{"published_at": "not a date"}'),
    '"not an object"'::jsonb,
    pg_temp.item('b7', 'Good', jsonb_build_object('section', pg_temp.section_name('recipe'),
      'image_url', 'ftp://bad')))),
  '(1,0,0,6)', 'malformed items are skipped and the rest of the batch goes in');
select is(
  (select row(a.section, a.image_url)::text from sources.articles a where a.external_id = 'b7'),
  row('recipe', null::text)::text, 'a bad image link is dropped, not the article');
select is(pg_temp.ingest('nowhere', '[]'), 'kv:not_found', 'an unknown source is refused');
select sources.register_source('test_off', actors.upsert_organization('test', 'off', 'Off Page'),
  'rss', '{"content_language": "en"}');
update actors.actors set status = 'inactive'
where actor_id = (select page_actor_id from sources.sources where source_key = 'test_off');
select is(pg_temp.ingest('test_off', jsonb_build_array(pg_temp.item('e1', 'One'))), 'kv:not_active',
  'a source whose page is not active is refused before any item');
select is((select count(*)::integer from sources.articles where source_key = 'test_off'), 0,
  'and nothing of the batch goes in');
select is(pg_temp.ingest('jou_jordi', '{}'), 'kv:invalid', 'items must be an array');

-- The article's post is a post -----------------------------------------------------------
select post_id as id from sources.articles where external_id = 'a1' \gset p1_
select is(
  pg_temp.as_account(:'m_id', format(
    'select c.state from api.add_comment(%L, %L, %L) c', :'p1_id', 'Nice piece',
    actors.actor_of(:'m_id'))),
  'published', 'a member comments on an article''s post');
select is(
  pg_temp.as_account(:'m_id', format(
    $$select 'ok' from api.react('post', %L, 'like')$$, :'p1_id')),
  'ok', 'and reacts to it');
select is(
  pg_temp.as_account(:'o_id', format(
    $$select row(t.comment_count, t.reaction_counts ->> 'like')::text
      from api.get_timeline('actor', %L) t where t.post_id = %L$$, :'jj_id', :'p1_id')),
  row(1, '1')::text, 'another member sees the comment and the reaction counted on it');

-- list_articles ----------------------------------------------------------------------------
update sources.articles set published_at = '2026-12-10T12:00:00Z'::timestamptz
  + (case external_id when 'a1' then 1 when 'a2' then 2 else 3 end) * interval '1 hour';
select is(pg_temp.heads(:'m_id'), 'Good,Two, revised,One', 'newest first');
select is(pg_temp.heads(:'m_id', 'news'), 'One', 'filtered by section code');
select is(pg_temp.heads(:'m_id', 'podcast'), '', 'an empty section is an empty page');
select is(
  pg_temp.as_account(:'m_id', $$select string_agg(t.post_id::text || '/' || t.section_code, ',')
    from api.list_articles('news', null) t$$),
  :'p1_id' || '/news', 'an article carries its post id and section code');

select is(pg_temp.ingest('jou_jordi', (select jsonb_agg(pg_temp.item('c' || i, 'C' || i,
    jsonb_build_object('published_at', '2026-12-01T00:00:00Z'::timestamptz + i * interval '1 minute')))
  from generate_series(1, 20) i)), '(20,0,0,0)', 'twenty more');
select pg_temp.as_account(:'m_id', $$select t.next_cursor from api.list_articles(null, null)
  with ordinality t order by t.ordinality desc limit 1$$) as c \gset cur_
select is(
  pg_temp.as_account(:'m_id', $$select count(*)::text || '/' || count(t.next_cursor)::text
    from api.list_articles(null, null) t$$),
  '20/1', 'a page holds 20 and only its last row carries the cursor');
select is(pg_temp.heads(:'m_id', null, :'cur_c'), 'C3,C2,C1', 'the cursor gives the rest');
select is(pg_temp.heads(:'m_id', null, 'not a cursor!'), 'kv:invalid', 'a bad cursor is refused');

insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'p1_id');
select is(pg_temp.heads(:'m_id', 'news'), '',
  'an article whose post a moderator hid leaves the list');

-- Subscribe ----------------------------------------------------------------------------------
select is(pg_temp.as_account(:'m_id', 'select coalesce(api.get_subscribe_url(), ''none'')'),
  'none', 'no subscribe link is set until K74, so members read null');

-- The source cap counts posts by source page ----------------------------------------------
select sources.register_source('test_one', actors.upsert_organization('test', 'one', 'One Page'),
  'rss', '{"content_language": "en"}');
select sources.register_source('test_two', actors.upsert_organization('test', 'two', 'Two Page'),
  'rss', '{"content_language": "en"}');
select page_actor_id as id from sources.sources where source_key = 'test_one' \gset s1_
select page_actor_id as id from sources.sources where source_key = 'test_two' \gset s2_
select is(
  pg_temp.ingest('test_one', jsonb_build_array(pg_temp.item('f1', 'F1'), pg_temp.item('f2', 'F2'),
    pg_temp.item('f3', 'F3')))
  || pg_temp.ingest('test_two', jsonb_build_array(pg_temp.item('g1', 'G1'), pg_temp.item('g2', 'G2'),
    pg_temp.item('g3', 'G3'))),
  '(3,0,0,0)(3,0,0,0)', 'two sources, three articles each');
update content.posts set created_at = '2026-12-16 09:00Z'::timestamptz + random() * interval '1 hour'
where author_actor_id in (:'s1_id', :'s2_id');
update kernel.config set value = '2' where key = 'feed.source_daily_cap';
select is(
  pg_temp.as_account(:'m_id', format(
    $$select count(*) filter (where t.author_actor_id = %L) || '/'
          || count(*) filter (where t.author_actor_id = %L)
      from api.get_timeline('everyone') t$$, :'s1_id', :'s2_id')),
  '2/2', 'each source page is capped on its own');

select * from finish();
rollback;

-- A withdrawn story's post says so to the app (0166), however it was withdrawn, and stops when
-- the story returns. All text is an English placeholder.
begin;
select plan(5);

create function pg_temp.item(slug text, days integer) returns jsonb
language sql as $$
  select jsonb_build_object('external_id', slug, 'slug', slug, 'headline', slug, 'teaser', 'Teaser',
    'url', 'https://example.com/' || slug, 'published_at', now() - days * interval '1 day')
$$;
create function pg_temp.sync(variadic slugs text[]) returns void
language sql as $$
  select api.sync_feed(f.feed_id, (
    select jsonb_agg(pg_temp.item(u.slug, case u.slug when 'old' then 5 else 1 end))
    from unnest(slugs) u (slug)))
  from sources.feeds f where f.source_key = 'test_news'
$$;
-- What a member's app gets: withdrawn, and the story's languages.
create function pg_temp.said(account uuid, slug text) returns text
language plpgsql as $$
declare
  post uuid := (select a.post_id from sources.articles a
                where a.source_key = 'test_news' and a.pair_key = 'news/' || slug);
  result text;
begin
  perform tests.set_member(account);
  select row(p.subject_preview -> 'withdrawn', p.subject_preview -> 'versions' ? 'en')::text
  into result from api.get_post(post) p;
  perform tests.reset_role();
  return result;
end $$;

select tests.make_member() as id \gset m_
select sources.register_source('test_news', actors.upsert_organization('test', 'news', 'Test News'),
  'rss', '{"content_language": "en"}') \g /dev/null
select sources.switch_feed(sources.register_feed(
  'test_news', 'https://example.com/f', 'en', 'news', 'News'), 'active') \g /dev/null

select pg_temp.sync('old', 'gone') \g /dev/null
select is(pg_temp.said(:'m_id', 'gone'), '(,t)', 'a story on the site says nothing');
select pg_temp.sync('old') \g /dev/null
select pg_temp.sync('old') \g /dev/null
select is(pg_temp.said(:'m_id', 'gone'), '(true,t)',
  'two reads without it: its post says so, and keeps the headline in its language');
select pg_temp.sync('old', 'gone') \g /dev/null
select is(pg_temp.said(:'m_id', 'gone'), '(,t)', 'and no longer once the story is back');

select sources.withdraw_story((select a.article_id from sources.articles a
  where a.source_key = 'test_news' and a.pair_key = 'news/old')) \g /dev/null
select is(pg_temp.said(:'m_id', 'old'), '(true,t)', 'so does one withdrawn by hand');
select is(
  (select string_agg(r.rolname, ',' order by r.rolname) from pg_catalog.pg_roles r
   where r.rolname in ('anon', 'authenticated')
     and (has_function_privilege(r.oid, 'sources.withdraw_story(uuid)', 'execute')
       or has_function_privilege(r.oid, 'sources.story_preview(uuid)', 'execute'))),
  null, 'only the server may withdraw a story or make a preview');

select * from finish();
rollback;

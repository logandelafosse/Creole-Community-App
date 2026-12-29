-- K76: list_article_sections gives each section code with its source's own name.
begin;
select plan(5);

select tests.make_member() as id \gset m_
select tests.make_account() as id \gset gate_

-- A section shows once it has a story (0164).
select sources.ingest_articles('jou_jordi', (select jsonb_agg(jsonb_build_object(
    'external_id', e.value, 'headline', 'In ' || e.value, 'section', e.value,
    'url', 'https://example.com/' || e.value))
  from sources.sources s, jsonb_each_text(s.config -> 'sections') e
  where s.source_key = 'jou_jordi')) \g /dev/null

-- The source's names come from its config (data, not written here).
select is(tests.as_account(:'m_id', $$select string_agg(section_code || '=' || name, ','
    order by section_code) from api.list_article_sections()$$),
  (select string_agg(e.value || '=' || e.key, ',' order by e.value)
   from sources.sources s, jsonb_each_text(s.config -> 'sections') e
   where s.source_key = 'jou_jordi'),
  'a member reads each section code with the name the source gives it');

-- One story in a section of the test sources.
create function pg_temp.story(source text, section text) returns void
language sql as $$
  select sources.ingest_articles(source, jsonb_build_array(jsonb_build_object('external_id', section,
    'headline', 'In ' || section, 'section', section, 'url', 'https://example.com/' || section)))
$$;

-- A newer source's codes are added, a shared one by the older name; inactive pages are not.
select sources.register_source('test_two', actors.upsert_organization('test', 'two', 'Two Page'),
  'rss', '{"content_language": "en", "sections": {"Aaa Headlines": "news", "Odd": "weather"}}');
select pg_temp.story('test_two', c) from unnest(array['news', 'weather']) c \g /dev/null
select is(
  tests.as_account(:'m_id', $$select count(*) || '/' || max(name) filter (
    where section_code = 'news') from api.list_article_sections()$$),
  (select '7/' || key from sources.sources, jsonb_each_text(config -> 'sections')
   where source_key = 'jou_jordi' and value = 'news'), 'one row per code, the oldest name');
select sources.register_source('test_3', actors.upsert_organization('test', 'three', 'Three'),
  'rss', '{"content_language": "en", "sections": {"Gone Name": "gone_code"}}');
select pg_temp.story('test_3', 'gone_code') \g /dev/null
update actors.actors set status = 'inactive'
where actor_id = (select page_actor_id from sources.sources where source_key = 'test_3');
select is(tests.as_account(:'m_id', $$select count(*) from api.list_article_sections()
  where section_code = 'gone_code' or name = 'Gone Name'$$), '0', 'inactive pages are left out');

select ok(
  not has_function_privilege('anon', 'api.list_article_sections()', 'execute')
  and has_function_privilege('authenticated', 'api.list_article_sections()', 'execute'),
  'visitors who are not signed in cannot list sections');
select is(tests.as_account(:'gate_id', 'select count(*) from api.list_article_sections()'),
  'kv:not_active',
  'an account at the gate cannot list sections');

select * from finish();
rollback;

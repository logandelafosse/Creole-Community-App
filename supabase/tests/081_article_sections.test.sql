-- K76: list_article_sections gives each section code with its source's own name.
begin;
select plan(5);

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

select tests.make_member() as id \gset m_
select tests.make_account() as id \gset gate_

-- The source's names come from its config (data, not written here).
select is(pg_temp.as_account(:'m_id', $$select string_agg(section_code || '=' || name, ','
    order by section_code) from api.list_article_sections()$$),
  (select string_agg(e.value || '=' || e.key, ',' order by e.value)
   from sources.sources s, jsonb_each_text(s.config -> 'sections') e
   where s.source_key = 'jou_jordi'),
  'a member reads each section code with the name the source gives it');

-- A newer source: a code it names again shows once, by the older source's name; a new code
-- is added. A source whose page is inactive is left out.
select sources.register_source('test_two', actors.upsert_organization('test', 'two', 'Two Page'),
  'rss', '{"content_language": "en", "sections": {"Aaa Headlines": "news", "Odd": "weather"}}');
select is(
  pg_temp.as_account(:'m_id', $$select count(*) || '/' || max(name) filter (
    where section_code = 'news') from api.list_article_sections()$$),
  (select '7/' || key from sources.sources, jsonb_each_text(config -> 'sections')
   where source_key = 'jou_jordi' and value = 'news'),
  'one row per code, with the oldest source''s name where two map to one code');
select sources.register_source('test_3', actors.upsert_organization('test', 'three', 'Three'),
  'rss', '{"content_language": "en", "sections": {"Gone Name": "gone_code"}}');
update actors.actors set status = 'inactive'
where actor_id = (select page_actor_id from sources.sources where source_key = 'test_3');
select is(pg_temp.as_account(:'m_id', $$select count(*) from api.list_article_sections()
  where section_code = 'gone_code' or name = 'Gone Name'$$), '0', 'inactive pages are left out');

select ok(
  not has_function_privilege('anon', 'api.list_article_sections()', 'execute')
  and has_function_privilege('authenticated', 'api.list_article_sections()', 'execute'),
  'visitors who are not signed in cannot list sections');
select is(pg_temp.as_account(:'gate_id', 'select count(*) from api.list_article_sections()'),
  'kv:not_active',
  'an account at the gate cannot list sections');

select * from finish();
rollback;

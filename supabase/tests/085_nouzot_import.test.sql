-- K78: the Nouzòt import. The first run is a backfill (no posts), counts match
-- the export, a re-run updates rows and adds no duplicates, and a row that
-- fails validation is reported with its external id.
-- Test data is neutral English; Nouzòt's own names are not written here.
begin;
select plan(29);

-- api.import_source as the server: (resources, organizations, announced, failed ids), or the error.
create function pg_temp.run(export jsonb, error text default null, key text default 'nouzot')
returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  select row(i.resources, i.organizations, i.announced,
             (select string_agg(coalesce(f ->> 'external_id', '#' || (f ->> 'index')), ','
                                order by f ->> 'list', (f ->> 'index')::integer)
              from jsonb_array_elements(i.failed) f))::text
  into result from api.import_source(key, export, error) i;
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

create function pg_temp.res(id text, title text, type text default 'book') returns jsonb
language sql as $$
  select jsonb_build_object('external_id', id, 'title', title, 'type', type,
    'url', 'https://example.com/r/' || id)
$$;

create function pg_temp.org(id text, name text, type text default 'cultural',
                            extra jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('external_id', id, 'name', name, 'type', type,
    'contact', '{"website": "https://example.com/o"}'::jsonb) || extra
$$;

create function pg_temp.posts() returns integer
language sql as $$ select count(*)::integer from content.posts $$;

create function pg_temp.pages() returns integer
language sql as $$ select count(*)::integer from actors.pages where source = 'nouzot' $$;

create function pg_temp.resources() returns integer
language sql as $$
  select count(*)::integer from library.resources where source_key = 'nouzot'
$$;

select tests.make_member() as id \gset m_

-- Setup ---------------------------------------------------------------------------------
select is(
  (select row(s.kind, s.page_actor_id = v.page_actor_id)::text
   from sources.sources s join library.providers v on v.source_key = s.source_key
   where s.source_key = 'nouzot'),
  row('import', true)::text,
  'nouzot is an import source bound to the page the library announces from');
select ok((select config ->> 'export_url' from sources.sources where source_key = 'nouzot')
  ~ '^https://', 'its config names the export');
select ok(not exists (select from sources.due_sources() where source_key = 'nouzot'),
  'the RSS tick never picks the import');
select is(sources.import_request('nouzot') - 'export_url',
  '{"source_key": "nouzot", "timeout_ms": 15000, "max_bytes": 10000000}'::jsonb,
  'the import request carries the fetch limits from kernel.config');
select is(sources.import_request('jou_jordi'), null, 'an RSS source has no import request');
select throws_ok($$select sources.start_import('jou_jordi')$$, 'kv:not_found',
  'only an import source can be started');
select is(sources.start_import('nouzot'), null, 'starting the import is a no-op until configured');

-- Privileges ------------------------------------------------------------------------------
select ok(
  not has_function_privilege('authenticated', 'api.import_source(text,jsonb,text)', 'execute')
  and not has_function_privilege('anon', 'api.import_source(text,jsonb,text)', 'execute')
  and has_function_privilege('service_role', 'api.import_source(text,jsonb,text)', 'execute')
  and not has_function_privilege('authenticated', 'sources.start_import(text)', 'execute'),
  'only the service role can import');

-- First run: the backfill -----------------------------------------------------------------
select pg_temp.posts() as n \gset posts_before_
select is(
  pg_temp.run(jsonb_build_object(
    'resources', jsonb_build_array(
      pg_temp.res('r1', 'First book'), pg_temp.res('r2', 'Lessons', 'learning'),
      pg_temp.res('r3', 'Odd one', 'poster'), pg_temp.res('r4', ''),
      '"not a row"'::jsonb),
    'organizations', jsonb_build_array(
      pg_temp.org('o1', 'Dance hall'), pg_temp.org('s1', 'Corner shop', 'business'),
      pg_temp.org('o2', ''), pg_temp.org('o3', 'Club', 'cultural', '{"contact": {"fax": "1"}}'),
      pg_temp.org('o4', 'Band', 'music', '{"links": ["ftp://example.com"]}'),
      pg_temp.org('o5', 'Kitchen', 'no_such_type')))),
  row(2, 2, false, 'o2,o3,o4,o5,r3,r4,#4')::text,
  'the backfill counts the rows that went in and reports each failed row by external id');
select is(pg_temp.resources(), 2, 'the resources in the library match the valid rows');
select is(pg_temp.pages(), 2, 'the organizations and shops in the directory match the valid rows');
select is(
  (select string_agg(row(p.external_id, p.name, p.organization_type, p.claimed,
                         p.contact ->> 'website')::text, ';' order by p.external_id)
   from actors.pages p where p.source = 'nouzot'),
  '(o1,"Dance hall",cultural,f,https://example.com/o);(s1,"Corner shop",business,f,https://example.com/o)',
  'organizations and shops become unclaimed pages with their details');
select is(pg_temp.posts(), :posts_before_n, 'the backfill creates no feed post');
select is(
  (select row(last_ok_at is not null, last_error)::text from sources.sync_state
   where source_key = 'nouzot'),
  row(true, null::text)::text, 'a run that went through is marked ok');

-- Re-run: updates, no duplicates, new resources announced -----------------------------------
select actor_id as id from actors.pages where source = 'nouzot' and external_id = 'o1' \gset o1_
select resource_id as id from library.resources where external_id = 'r1' \gset r1_
select is(
  pg_temp.run(jsonb_build_object(
    'resources', jsonb_build_array(
      pg_temp.res('r1', 'First book, second edition'), pg_temp.res('r2', 'Lessons', 'learning'),
      pg_temp.res('r5', 'New video', 'video')),
    'organizations', jsonb_build_array(
      pg_temp.org('o1', 'Dance hall and cafe'), pg_temp.org('s1', 'Corner shop', 'business')))),
  row(3, 2, true, null::text)::text, 'a re-run reads every row and announces new ones');
select is(pg_temp.resources(), 3, 're-running adds no duplicate resources');
select is(pg_temp.pages(), 2, 're-running adds no duplicate pages');
select is((select title from library.resources where resource_id = :'r1_id'),
  'First book, second edition', 'a changed resource is updated in place');
select is((select name from actors.pages where actor_id = :'o1_id'), 'Dance hall and cafe',
  'a changed organization is updated in place');
select is(pg_temp.posts(), :posts_before_n + 1, 'only the new resource gets a post');
select ok(
  (select post_id is not null from library.resources where external_id = 'r5')
  and (select bool_and(post_id is null) from library.resources
       where external_id in ('r1', 'r2')),
  'the announcing post belongs to the new resource');

-- A claimed page keeps the details its managers set.
update actors.pages set claimed = true, name = 'Managed name' where actor_id = :'o1_id';
select is(
  pg_temp.run('{"resources": [], "organizations": []}'::jsonb || jsonb_build_object(
    'organizations', jsonb_build_array(pg_temp.org('o1', 'Imported name')))),
  row(0, 1, true, null::text)::text, 'a run with only an organization');
select is((select name from actors.pages where actor_id = :'o1_id'), 'Managed name',
  'a claimed page is not overwritten by the import');

-- Failures ----------------------------------------------------------------------------------
select is(pg_temp.run(null, 'fetch:timeout'), null, 'a failed fetch returns no counts');
select is(
  (select row(last_ok_at is not null, last_error)::text from sources.sync_state
   where source_key = 'nouzot'),
  row(true, 'fetch:timeout')::text, 'a failed fetch is recorded for the next run');
select is(pg_temp.run('{"resources": []}'), 'kv:invalid', 'an export without both lists');
select is(pg_temp.run('{"resources": [], "organizations": []}', null, 'jou_jordi'),
  'kv:not_found', 'an RSS source cannot be imported into');
select is(pg_temp.run('{"resources": [], "organizations": []}', null, 'nope'), 'kv:not_found',
  'an unknown source');
select matches(
  pg_temp.as_account(:'m_id',
    $$select (api.import_source('nouzot', '{"resources": [], "organizations": []}')).resources::text$$),
  'permission denied', 'a member calling import_source is refused');

select * from finish();
rollback;

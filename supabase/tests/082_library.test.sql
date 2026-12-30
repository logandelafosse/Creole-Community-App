-- K77: library resources from Nouzòt, accent-insensitive search, filters by
-- type, idempotent upsert, and an announcing post only when asked.
-- Test data is neutral English; Nouzòt's own names are not written here.
begin;
select plan(67);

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

-- Upsert as the server; the resource id as text, or the error.
create function pg_temp.upsert(
  ext text, title text, type text, announce boolean default false,
  description text default null, url text default null, source text default 'nouzot'
) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  select library.upsert_resource(ext, title, type, description,
    coalesce(url, 'https://example.com/r/' || ext), null, announce, source)::text into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- The titles of one page of search_resources, in order, or the error.
create function pg_temp.titles(account uuid, type text default null, search text default null,
                               cur text default null)
returns text
language sql as $$
  select tests.as_account(account, format(
    'select coalesce(string_agg(t.title, '','' order by t.ordinality), '''')
     from api.search_resources(%L, %L, %L) with ordinality t', type, search, cur))
$$;

create function pg_temp.resource_posts() returns integer
language sql as $$
  select count(*)::integer from content.posts p
  join library.providers v on v.page_actor_id = p.author_actor_id
  where v.source_key = 'nouzot' and p.subject_type = 'resource'
$$;

select tests.make_member() as id \gset m_
select tests.make_account() as id \gset gate_

-- Schema --------------------------------------------------------------------------------
select is(
  (select string_agg(code, ',' order by sort) from library.resource_types),
  'book,learning,podcast,video,music', 'five resource types, stored as codes in the app''s order');
select is(
  (select row(a.kind, p.source, p.external_id, p.claimed, p.organization_type)::text
   from library.providers v join actors.actors a on a.actor_id = v.page_actor_id
   join actors.pages p on p.actor_id = v.page_actor_id where v.source_key = 'nouzot'),
  row('page', 'nouzot_page', 'nouzot', false, 'language')::text,
  'the Nouzot source is bound to its own unclaimed page, outside the directory''s key space');
select ok(
  (select bool_and(c.relrowsecurity) from pg_class c
   where c.relnamespace = 'library'::regnamespace and c.relkind = 'r'),
  'every library table has RLS on');

-- Privileges -------------------------------------------------------------------------------
select ok(
  has_function_privilege('service_role',
    'library.upsert_resource(text,text,text,text,text,text,boolean,text,text,text[])', 'execute')
  and not has_function_privilege('authenticated',
    'library.upsert_resource(text,text,text,text,text,text,boolean,text,text,text[])', 'execute')
  and not has_function_privilege('anon',
    'library.upsert_resource(text,text,text,text,text,text,boolean,text,text,text[])', 'execute'),
  'only the service role can upsert');
select matches(
  tests.as_account(:'m_id',
    $$select library.upsert_resource('x', 'X', 'book', null, 'https://example.com/x')::text$$),
  'permission denied', 'a member calling upsert_resource is refused');
select ok(
  not has_function_privilege('anon', 'api.search_resources(text,text,text,text)', 'execute')
  and not has_function_privilege('anon', 'api.get_resource(uuid)', 'execute')
  and not has_function_privilege('anon', 'api.list_learning_resources(text,text)', 'execute')
  and not has_table_privilege('anon', 'library.resources', 'select')
  and not has_table_privilege('authenticated', 'library.resources', 'select'),
  'visitors who are not signed in cannot read resources, and members read only through api');
select matches(
  pg_temp.as_anon($$select count(*)::text from api.search_resources(null, null, null)$$),
  'permission denied', 'an anon search is refused');
select matches(
  pg_temp.as_anon($$select count(*)::text from api.list_learning_resources()$$),
  'permission denied', 'an anon learning list is refused');
select is(pg_temp.titles(:'gate_id'), 'kv:not_active', 'an account at the gate cannot search');

-- Backfill: announce = false ---------------------------------------------------------------
select pg_temp.upsert('r1', 'Café guide', 'book') as id \gset r1_
select pg_temp.upsert('r2', 'Cafe notes', 'learning') as id \gset r2_
select pg_temp.upsert('r3', 'Fiddle tunes', 'music') as id \gset r3_
select pg_temp.upsert('r4', 'Garden walk', 'video', description => 'A cafe at the end') as id \gset r4_
select is((select count(*)::integer from library.resources), 4, 'the backfill stores four resources');
select is(pg_temp.resource_posts(), 0, 'a backfill with announce = false creates no posts');

-- Idempotent upsert ---------------------------------------------------------------------------
select is(pg_temp.upsert('r1', 'Café guide', 'book'), :'r1_id',
  'the same external id again returns the same resource');
select is((select count(*)::integer from library.resources where external_id = 'r1'), 1,
  'the same external id twice is one row');
select is(pg_temp.upsert('r1', 'Café guide, second edition', 'book', description => 'Longer'),
  :'r1_id', 'a changed item keeps its resource');
select is(
  (select row(title, description)::text from library.resources where resource_id = :'r1_id'),
  row('Café guide, second edition', 'Longer')::text, 'changed fields update');
select is(pg_temp.upsert('r1', 'Café guide', 'book', announce => true), :'r1_id',
  'announce on a resource that is not new');
select is(pg_temp.resource_posts(), 0, 'announce on a known resource creates no post');

-- Announce a new resource ---------------------------------------------------------------------
select pg_temp.upsert('r5', 'Story hour', 'video', announce => true) as id \gset r5_
select is(pg_temp.resource_posts(), 1, 'a new resource with announce = true gets one post');
select is(
  (select row(p.subject_id, p.subject_preview ->> 'title', p.subject_preview ->> 'type',
              p.state)::text
   from content.posts p join library.resources r on r.post_id = p.post_id
   where r.resource_id = :'r5_id'),
  row(:'r5_id', 'Story hour', 'video', 'published')::text,
  'the post is a resource subject post with the resource as its preview');
select is(pg_temp.upsert('r5', 'Story hour', 'video', announce => true), :'r5_id',
  'announcing the same resource again');
select is(pg_temp.resource_posts(), 1, 'the same resource again creates no second post');
select is(pg_temp.upsert('r5', 'Story hour live', 'video', announce => true), :'r5_id',
  'a changed announced resource');
select is(
  (select p.subject_preview ->> 'title' from content.posts p
   join library.resources r on r.post_id = p.post_id where r.resource_id = :'r5_id'),
  'Story hour live', 'a changed resource refreshes its post''s preview');
select is(pg_temp.resource_posts(), 1, 'and still has one post');

-- Refusals ---------------------------------------------------------------------------------
select is(pg_temp.upsert('r9', 'Shop', 'shop'), 'kv:invalid',
  'an unknown type (shops go to the directory) is refused');
select is(pg_temp.upsert('r9', '   ', 'book'), 'kv:invalid', 'an empty title is refused');
select is(pg_temp.upsert('r9', E'\t\n\t', 'book'), 'kv:invalid',
  'a title of only tabs and newlines is refused');
select throws_ok(
  $$insert into library.resources (source_key, external_id, title, type, url)
    values ('nouzot', 'r9', E'\t\n', 'book', 'https://example.com/r/r9')$$,
  '23514', null, 'the table refuses a title of only tabs and newlines too');
select is(pg_temp.upsert('r9', 'Bad link', 'book', url => 'javascript:alert(1)'), 'kv:invalid',
  'a link that is not http(s) is refused');
select is(pg_temp.upsert('r9', 'Elsewhere', 'book', source => 'nowhere'), 'kv:not_found',
  'an unknown source is refused');

-- Search: accents, type, both -----------------------------------------------------------------
select is(pg_temp.titles(:'m_id', search => 'cafe'), 'Café guide,Cafe notes,Garden walk',
  'a search without accents finds titles with and without them, and descriptions');
select is(pg_temp.titles(:'m_id', search => 'CAFÉ'), 'Café guide,Cafe notes,Garden walk',
  'a search with an accent and in capitals finds the same');
select is(pg_temp.titles(:'m_id', type => 'music'), 'Fiddle tunes', 'a type filter alone');
select is(pg_temp.titles(:'m_id', type => 'book', search => 'café'), 'Café guide',
  'search and type combine');
select is(pg_temp.titles(:'m_id', type => 'video', search => 'cafe'), 'Garden walk',
  'search and type combine on the description too');
select is(pg_temp.titles(:'m_id', search => '%'), '', 'a wildcard is searched as itself');
select is(pg_temp.titles(:'m_id', type => 'shop'), 'kv:invalid', 'an unknown type is refused');
select is(
  tests.as_account(:'m_id', $$select string_agg(title, ',') from api.list_learning_resources()$$),
  'Cafe notes', 'the learning list holds only learning resources');

-- One resource ---------------------------------------------------------------------------------
select is(
  tests.as_account(:'m_id', format(
    $$select row(r.type_code, r.title, r.url, r.post_id is not null)::text
      from api.get_resource(%L) r$$, :'r5_id')),
  row('video', 'Story hour live', 'https://example.com/r/r5', true)::text,
  'get_resource returns the resource and its post');
select is(
  tests.as_account(:'m_id', format(
    $$select (r.post_id is null)::text from api.get_resource(%L) r$$, :'r1_id')),
  'true', 'a resource that was never announced has no post');
select is(
  tests.as_account(:'m_id', format(
    $$select count(*)::text from api.get_resource(%L)$$, gen_random_uuid())),
  'kv:not_found', 'an unknown resource is not found');
update content.posts set state = 'deleted', deleted_at = now()
where post_id = (select post_id from library.resources where resource_id = :'r5_id');
select is(
  tests.as_account(:'m_id', format(
    $$select (r.post_id is null)::text from api.get_resource(%L) r$$, :'r5_id')),
  'true', 'a post the member may not see is not handed out');
select is(
  tests.as_account(:'m_id',
    $$select string_agg(title || ':' || (post_id is null)::text, ',')
      from api.search_resources(null, 'story', null)$$),
  'Story hour live:true', 'a resource whose post was deleted is still listed, with no post');

-- Pages ---------------------------------------------------------------------------------------
select count(pg_temp.upsert('p' || i, 'Page item ' || lpad(i::text, 2, '0'), 'book')) as n
from generate_series(1, 25) i \gset ins_
select is(
  pg_temp.titles(:'m_id', type => 'book', search => 'page item'),
  (select string_agg('Page item ' || lpad(i::text, 2, '0'), ',' order by i)
   from generate_series(1, 20) i),
  'a page holds 20 resources in title order');
select tests.as_account(:'m_id',
  $$select next_cursor from api.search_resources('book', 'page item', null) offset 19$$) as c \gset p1_
select ok(:'p1_c' ~ '^[A-Za-z0-9_-]+$', 'the last row of a full page carries a cursor');
select is(
  tests.as_account(:'m_id',
    $$select count(*)::text from api.search_resources('book', 'page item', null)
      where next_cursor is not null$$),
  '1', 'only the last row carries it');
select is(
  pg_temp.titles(:'m_id', type => 'book', search => 'page item', cur => :'p1_c'),
  'Page item 21,Page item 22,Page item 23,Page item 24,Page item 25',
  'the cursor gives the next page with no repeats');
select is(
  tests.as_account(:'m_id', format(
    $$select count(*)::text from api.search_resources('book', 'page item', %L)
      where next_cursor is not null$$, :'p1_c')),
  '0', 'the last page carries no cursor');
select is(pg_temp.titles(:'m_id', cur => 'not-a-cursor'), 'kv:invalid', 'a bad cursor is refused');

-- Two titles with the same sort key split across a page boundary.
select count(pg_temp.upsert('t' || i, 'Tie ' || lpad(i::text, 2, '0'), 'music')) as n
from generate_series(1, 19) i \gset tie_
select pg_temp.upsert('ta', 'Tie café', 'music') as id \gset ta_
select pg_temp.upsert('tb', 'tie cafe', 'music') as id \gset tb_
select tests.as_account(:'m_id',
  $$select next_cursor from api.search_resources('music', 'tie', null) offset 19$$) as c \gset t1_
select is(
  tests.as_account(:'m_id', format(
    $$select count(*)::text from api.search_resources('music', 'tie', null)
      where resource_id in (%L, %L)$$, :'ta_id', :'tb_id')),
  '1', 'the page boundary falls between two titles that normalize alike');
select is(
  tests.as_account(:'m_id', format(
    $$select count(*) || ',' || count(distinct resource_id) from (
        select resource_id from api.search_resources('music', 'tie', null)
        union all
        select resource_id from api.search_resources('music', 'tie', %L)) x$$, :'t1_c')),
  '21,21', 'across that boundary no resource repeats and none is skipped');

-- Languages (0087) -----------------------------------------------------------------------------
create function pg_temp.upsert_langs(ext text, title text, type text, langs text[]) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  select library.upsert_resource(ext, title, type, url => 'https://example.com/r/' || ext,
                                 languages => langs)::text into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;
create function pg_temp.in_language(account uuid, language text, type text default null,
                                    search text default null) returns text
language sql as $$
  select tests.as_account(account, format(
    'select coalesce(string_agg(t.title, '','' order by t.ordinality), '''')
     from api.search_resources(%L, %L, null, %L) with ordinality t', type, search, language))
$$;

select is((select string_agg(code, ',' order by sort) from library.languages),
  'kouri_vini,louisiana_french,louisiana_spanish', 'three Louisiana languages, stored as codes');
select is((select languages from library.resources where external_id = 'r1'), '{}'::text[],
  'a resource upserted without languages has none');
select pg_temp.upsert_langs('l1', 'Lang anthology', 'book',
  '{louisiana_french,kouri_vini,kouri_vini}') as id \gset l1_
select pg_temp.upsert_langs('l2', 'Lang lessons', 'learning', '{louisiana_french}') as id \gset l2_
select pg_temp.upsert_langs('l3', 'Lang songs', 'learning', '{louisiana_spanish}') as id \gset l3_
select is((select languages from library.resources where external_id = 'l1'),
  '{kouri_vini,louisiana_french}'::text[], 'languages are kept once each, in the table''s order');
select is(pg_temp.upsert_langs('l9', 'Lang odd', 'book', '{klingon}'), 'kv:invalid',
  'an unknown language is refused');
select is(pg_temp.upsert_langs('l9', 'Lang odd', 'book', array[null]::text[]), 'kv:invalid',
  'a null language is refused');
select is(pg_temp.in_language(:'m_id', 'louisiana_french'), 'Lang anthology,Lang lessons',
  'a language filter finds resources in that language, bilingual ones included');
select is(pg_temp.in_language(:'m_id', 'kouri_vini'), 'Lang anthology',
  'a resource in two languages is found under each');
select is(pg_temp.in_language(:'m_id', 'louisiana_french', 'learning', 'lessons'), 'Lang lessons',
  'language, type and search combine');
select is(pg_temp.in_language(:'m_id', 'es'), 'kv:invalid', 'an unknown language filter is refused');
select is(
  tests.as_account(:'m_id',
    $$select string_agg(title, ',') from api.list_learning_resources(null, 'louisiana_spanish')$$),
  'Lang songs', 'the learning list filters by language');
select is(
  tests.as_account(:'m_id', format($$select languages::text from api.get_resource(%L)$$, :'l1_id')),
  '{kouri_vini,louisiana_french}', 'get_resource returns the languages');
select is(
  tests.as_account(:'m_id',
    $$select languages::text from api.search_resources(search => 'lang lessons')$$),
  '{louisiana_french}', 'a search returns them too');
select pg_temp.upsert_langs('l2', 'Lang lessons', 'learning', '{kouri_vini}') as id \gset l2b_
select is(
  (select row(resource_id, languages)::text from library.resources where external_id = 'l2'),
  row(:'l2_id'::uuid, '{kouri_vini}'::text[])::text,
  'a changed language alone updates the resource in place');

-- Podcasts, a type of their own (0172) ---------------------------------------------------------
select pg_temp.upsert('t1', 'Talk show', 'learning') as id \gset t1_
select is(pg_temp.upsert('t1', 'Talk show', 'podcast'), :'t1_id',
  'a learning resource that becomes a podcast stays the same resource');
select is(pg_temp.titles(:'m_id', type => 'podcast'), 'Talk show', 'the podcast filter finds it');
select ok(
  tests.as_account(:'m_id', $$select string_agg(title, ',') from api.list_learning_resources()$$)
    not like '%Talk show%', 'and the learning list no longer has it');

select * from finish();
rollback;

-- K80: the directory and page editing. Members list active pages that have an
-- organization type, by name, filtered by type and searched by name without
-- case or accents, a page at a time. Only a manager of a page edits it; every
-- edit passes moderation.admit, shows at once, and emits an event with ids only.
begin;
select plan(49);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- The page names the caller lists, in order, or the error.
create function pg_temp.names(account uuid, type text default null, search text default null,
                              cursor text default null) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(string_agg(name, '','' order by ord), '''')
     from api.list_organizations(%L, %L, %L) with ordinality x(actor_id, name, description,
       organization_type, claimed, following, next_cursor, ord)', type, search, cursor))
$$;

create function pg_temp.edit(account uuid, page uuid, patch jsonb) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.update_page(%L, %L)) x', page, patch))
$$;

create function pg_temp.page(id uuid) returns text
language sql as $$
  select row(name, description, organization_type, contact, links, hours)::text
  from actors.pages where actor_id = id
$$;

-- People: two managers of Café Kréyòl, a member, an account in the gate, and a
-- manager who is suspended.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset s_
select tests.make_account() as id \gset gate_
insert into moderation.sanctions (account_id, kind, until)
values (:'s_id', 'suspension', now() + interval '3 days');

-- Pages made by migrations (the Jou Jòrdi page) stay out of the way.
update actors.actors set status = 'inactive' where kind = 'page';

-- Pages: three listed, one with no type, one inactive, one hidden, and one
-- that the member blocks.
select actors.upsert_organization('t', 'cafe', 'Café Kréyòl', 'Coffee', 'food') as id \gset cafe_
select actors.upsert_organization('t', 'band', 'Bon Temps Band', null, 'music') as id \gset band_
select actors.upsert_organization('t', 'hall', 'zydeco Hall', null, 'music') as id \gset hall_
select actors.upsert_organization('t', 'none', 'Aaa No Type') as id \gset none_
select actors.upsert_organization('t', 'gone', 'Aaa Gone', null, 'music') as id \gset gone_
select actors.upsert_organization('t', 'hid', 'Aaa Hidden', null, 'music') as id \gset hid_
select actors.upsert_organization('t', 'blk', 'Aaa Blocked', null, 'faith') as id \gset blk_
update actors.actors set status = 'inactive' where actor_id = :'gone_id';
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'hid_id');
insert into graph.blocks (blocker_actor_id, blocked_actor_id)
values (actors.actor_of(:'b_id'), :'blk_id');
insert into actors.page_roles (page_actor_id, account_id) values
  (:'cafe_id', :'a_id'), (:'cafe_id', :'s_id'), (:'gone_id', :'a_id');

-- Listing ---------------------------------------------------------------------------

select is(pg_temp.names(:'b_id'), 'Bon Temps Band,Café Kréyòl,zydeco Hall',
  'members list active, typed, unhidden pages by name, ignoring case, without pages they block');
select is(pg_temp.names(:'a_id'), 'Aaa Blocked,Bon Temps Band,Café Kréyòl,zydeco Hall',
  'a page blocked by someone else stays listed');
select is(pg_temp.names(:'b_id', 'music'), 'Bon Temps Band,zydeco Hall', 'type filters');
select is(pg_temp.names(:'b_id', null, 'kreyol'), 'Café Kréyòl', 'search ignores accents');
select is(pg_temp.names(:'b_id', null, '  CAFÉ  '), 'Café Kréyòl', 'and case and spaces');
select is(pg_temp.names(:'b_id', 'music', 'temps'), 'Bon Temps Band', 'type and search together');
select is(pg_temp.names(:'b_id', null, 'coffee'), '', 'search matches the name only');
select is(pg_temp.names(:'b_id', null, '%'), '', 'a % in the search is a plain character');
select is(pg_temp.names(:'b_id', null, 'temps_band'), '', 'so is an _');
select is(pg_temp.names(:'b_id', null, 'band\'), '', 'and a \ at the end');
select is(pg_temp.names(:'b_id', 'nope'), 'kv:invalid', 'an unknown type is refused');
select is(pg_temp.names(:'gate_id'), 'kv:not_active', 'an account in the gate lists nothing');
select ok(not has_function_privilege('anon', 'api.list_organizations(text,text,text)', 'execute'),
  'nor does anyone signed out');
select is(pg_temp.as_account(:'b_id', format(
    'select following::text from api.list_organizations(''music'', ''temps'')')), 'false',
  'a row says whether I follow the page');
select pg_temp.as_account(:'b_id', format('select api.follow(%L)::text', :'band_id'));
select is(pg_temp.as_account(:'b_id', format(
    'select following::text from api.list_organizations(''music'', ''temps'')')), 'true',
  'and turns true once I do');
insert into graph.mutes (muter_actor_id, muted_actor_id) values (actors.actor_of(:'b_id'), :'hall_id');
select is(pg_temp.names(:'b_id'), 'Bon Temps Band,Café Kréyòl', 'a page I mute is left out');
delete from graph.mutes where muted_actor_id = :'hall_id';

-- Paging: 31 food pages make a full page with a cursor, then one more.
insert into actors.actors (actor_id, kind)
select ('00000000-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid, 'page'
from generate_series(1, 31) i;
insert into actors.pages (actor_id, name, organization_type)
select ('00000000-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid,
       'Food ' || lpad(i::text, 2, '0'), 'food'
from generate_series(1, 31) i;
select pg_temp.as_account(:'b_id',
  'select next_cursor from api.list_organizations(''food'') where next_cursor is not null')
  as cursor \gset first_
select is(pg_temp.as_account(:'b_id',
    'select count(*)::text || '','' || count(next_cursor)::text
     from api.list_organizations(''food'')'), '30,1',
  'a full page has 30 rows and the last carries a cursor');
select is(pg_temp.names(:'b_id', 'food', null, :'first_cursor'), 'Food 30,Food 31',
  'the cursor continues after the last row');
select is(pg_temp.as_account(:'b_id', format(
    'select count(next_cursor)::text from api.list_organizations(''food'', null, %L)',
    :'first_cursor')), '0', 'and the last page carries none');
select is(pg_temp.names(:'b_id', 'food', 'food 3', :'first_cursor'), 'Food 30,Food 31',
  'search and cursor together');
select is(array[
    pg_temp.names(:'b_id', 'food', null, 'not-a-cursor'),
    pg_temp.names(:'b_id', 'food', null, '!!'),
    pg_temp.names(:'b_id', 'food', null, '00000000-0000-0000-0000-000000000030'),
    pg_temp.names(:'b_id', 'food', null,
      translate(encode(convert_to('{"n": "food 30"}', 'UTF8'), 'base64'), '+/=', '-_'))],
  array_fill('kv:invalid'::text, array[4]), 'a malformed cursor is refused');
update actors.pages set name = 'Early Food'
where actor_id = '00000000-0000-0000-0000-000000000030';
select is(pg_temp.names(:'b_id', 'food', null, :'first_cursor'), 'Food 31',
  'renaming the last row shown repeats nothing on the next page');
update actors.actors set status = 'inactive'
where actor_id = '00000000-0000-0000-0000-000000000030';
select is(pg_temp.names(:'b_id', 'food', null, :'first_cursor'), 'Food 31',
  'nor does it skip anything once that page is gone');

-- Organization types -----------------------------------------------------------------

select is(pg_temp.as_account(:'b_id',
    'select string_agg(code, '','' order by sort) from api.organization_types'),
  'cultural,language,education,music,media,food,faith,business,government,nonprofit,other',
  'members read the organization types in order');

-- Editing -----------------------------------------------------------------------------

select pg_temp.page(:'cafe_id') as before \gset cafe_
select is(pg_temp.edit(:'b_id', :'cafe_id', '{"name": "Mine now"}'), 'kv:forbidden',
  'a member who does not manage the page cannot edit it');
select is(pg_temp.page(:'cafe_id'), :'cafe_before', 'and nothing changes');
select is(pg_temp.edit(:'a_id', :'gone_id', '{"name": "Back"}'), 'kv:forbidden',
  'nor can a manager edit an inactive page');
select is(pg_temp.edit(:'a_id', actors.actor_of(:'a_id'), '{"name": "Me"}'), 'kv:not_found',
  'a member actor is not a page');
select is(pg_temp.edit(:'a_id', gen_random_uuid(), '{"name": "Who"}'), 'kv:not_found',
  'an unknown page is not found');

select is(pg_temp.edit(:'a_id', :'cafe_id', '{
    "name": "  Café Kréyòl Lafayette ", "description": "Coffee and talk",
    "organization_type": "cultural",
    "contact": {"email": "hi@example.org", "phone": "337 555 0100", "website": "", "address": "1 Main St"},
    "links": ["https://example.org", "http://example.org/menu"],
    "hours": {"mon": "8-5", "sat": " 9-1 ", "sun": ""}}'), 'ok',
  'a manager edits the page');
select is(pg_temp.page(:'cafe_id'),
  '("Café Kréyòl Lafayette","Coffee and talk",cultural,"{""email"": ""hi@example.org"", ""phone"": ""337 555 0100"", ""address"": ""1 Main St""}","{https://example.org,http://example.org/menu}","{""mon"": ""8-5"", ""sat"": ""9-1""}")',
  'trimmed, with blank contact and hours left out');
select is(pg_temp.as_account(:'b_id', format(
    'select row(name, organization_type, hours ->> ''sat'')::text from api.actor_view
     where actor_id = %L', :'cafe_id')), '("Café Kréyòl Lafayette",cultural,9-1)',
  'other members see the edit at once');
select is((select payload from kernel.domain_events where event_type = 'page.updated'
           order by id desc limit 1),
  jsonb_build_object('actor_id', :'cafe_id'::uuid), 'the edit emits page.updated with the id only');

select is(pg_temp.edit(:'a_id', :'cafe_id', '{"description": null, "hours": {}, "links": null}'),
  'ok', 'null or empty clears a field');
select is((select row(description, links, hours)::text from actors.pages where actor_id = :'cafe_id'),
  '(,{},)', 'description, links and hours are cleared');
select is(pg_temp.edit(:'a_id', :'cafe_id', '{}'), 'ok', 'an empty patch changes nothing');

select is(array[
    pg_temp.edit(:'a_id', :'cafe_id', '{"owner": "x"}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"name": "  "}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"name": null}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"organization_type": "nope"}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"contact": {"fax": "1"}}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"contact": {"email": "nope"}}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"contact": {"website": "example.org"}}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"links": ["javascript:alert(1)"]}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"links": "https://example.org"}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"hours": {"someday": "1-2"}}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"hours": {"mon": 9}}'),
    pg_temp.edit(:'a_id', :'cafe_id', format('{"description": "%s"}', repeat('x', 2001))::jsonb),
    pg_temp.edit(:'a_id', :'cafe_id', '"name"')],
  array_fill('kv:invalid'::text, array[13]),
  'unknown keys, a blank name, an unknown type, bad contact, links or hours are refused');
select is(pg_temp.edit(:'a_id', :'cafe_id',
    jsonb_build_object('links', (select jsonb_agg('https://example.org/' || i)
                                 from generate_series(1, 11) i))),
  'kv:invalid', 'more than ten links are refused');

-- admit --------------------------------------------------------------------------------
insert into moderation.word_filter (term, list) values ('badword', 'block'), ('iffy', 'hold');
select is(array[
    pg_temp.edit(:'a_id', :'cafe_id', '{"name": "The badword cafe"}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"description": "A badword here"}')],
  array['kv:blocked_term', 'kv:blocked_term'],
  'a blocked term in the name or description is refused by admit');
select is(array[
    pg_temp.edit(:'a_id', :'cafe_id', '{"contact": {"address": "1 Badword St"}}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"hours": {"mon": "badword hours"}}'),
    pg_temp.edit(:'a_id', :'cafe_id', '{"links": ["https://example.org/badword"]}')],
  array_fill('kv:blocked_term'::text, array[3]),
  'and so is one in the contact, hours or links');
select is(pg_temp.edit(:'a_id', :'cafe_id', '{"description": "Somewhat iffy"}'), 'ok',
  'a held term saves, as a profile does');
select is(pg_temp.edit(:'s_id', :'cafe_id', '{"name": "Suspended"}'), 'kv:suspended',
  'a suspended manager is refused by admit');
select is(pg_temp.edit(:'gate_id', :'cafe_id', '{"name": "Gate"}'), 'kv:not_active',
  'and so is an account in the gate');

-- Reports -------------------------------------------------------------------------------
select is(pg_temp.as_account(:'b_id', format(
    'select ''ok'' from (select api.report(''profile'', %L, ''spam'')) x', :'cafe_id')), 'ok',
  'a member reports a page');
select is((select e.snapshot ->> 'display_name' from moderation.evidence e
           join moderation.cases c using (case_id) where c.subject_id = :'cafe_id'),
  (select name from actors.pages where actor_id = :'cafe_id'),
  'and the case holds the page as it stood, with its name');

-- Grants and registry --------------------------------------------------------------------
select is(pg_temp.as_account(:'a_id', format(
    'select actors.update_page(%L, %L, ''{}'')::text', :'a_id', :'cafe_id')),
  'permission denied for function update_page', 'members cannot call the module function');
select ok(not has_function_privilege('anon', 'api.update_page(uuid,jsonb)', 'execute'),
  'nor can anyone signed out edit');
select is(array(
    select f from unnest(array['api.update_page(uuid,jsonb)',
                               'actors.update_page(uuid,uuid,jsonb)']) f
    where not exists (select from kernel.write_rpcs w where w.object = f)),
  '{}'::text[], 'editing a page is registered as a write');
select is(array(select object from tests.invariant_violations()
                where object ~ '(update_page|list_organizations|organization_types)'),
  '{}'::text[], 'and keeps the invariants');

select * from finish();
rollback;

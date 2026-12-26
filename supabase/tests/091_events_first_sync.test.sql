-- The first events sync announces nothing (product owner, 2026-12-18): until a
-- source has completed an events sync (sources.sync_state.events_ok_at), the
-- events it imports are listed, each with its post, but the post is kept out of
-- every timeline (content.posts.in_feed). A later sync announces only events it
-- has not imported before; a known event is never announced afterwards.
begin;
select plan(20);
-- The events here are years ahead.
update kernel.config set value = '36500' where key = 'events.max_days_ahead';

create function pg_temp.sync(items jsonb, error text default null)
returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  select row(s.synced, s.past, s.skipped)::text into result
  from api.sync_events('jou_jordi', items, error) s;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

create function pg_temp.ev(id text, title text, extra jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('external_id', id, 'title', title,
    'starts_at', '2099-01-10T19:00:00', 'ends_at', '2099-01-10T21:00:00',
    'time_zone', 'America/Chicago', 'mode', 'in_person', 'place', 'Placeholder Hall') || extra
$$;

create function pg_temp.page() returns uuid
language sql as $$ select page_actor_id from sources.sources where source_key = 'jou_jordi' $$;

create function pg_temp.as_member(account uuid, sql text) returns text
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

-- The titles of the event posts a timeline shows the member, sorted.
create function pg_temp.shown(account uuid, kind text, id uuid default null) returns text
language sql as $$
  select pg_temp.as_member(account, format(
    'select coalesce(string_agg(subject_preview ->> %L, %L order by subject_preview ->> %L), %L)
     from api.get_timeline(%L, %L) where subject_type = %L',
    'title', ',', 'title', '', kind, id, 'event'))
$$;

create function pg_temp.listed(account uuid) returns text
language sql as $$
  select pg_temp.as_member(account,
    'select coalesce(string_agg(title, '','' order by title), '''') from api.list_events()')
$$;

create function pg_temp.posts() returns bigint
language sql as $$
  select count(*) from content.posts where author_actor_id = pg_temp.page() and subject_type = 'event'
$$;

select tests.make_member() as id \gset m_
insert into graph.follows (follower_actor_id, followee_actor_id)
values (actors.actor_of(:'m_id'), pg_temp.page());

-- Runs that don't complete leave the next one the first -------------------------------------
select is(pg_temp.sync('[]', 'fetch:timeout'), '(0,0,0)', 'a failed fetch is recorded');
update actors.actors set status = 'inactive' where actor_id = pg_temp.page();
select is(pg_temp.sync(jsonb_build_array(pg_temp.ev('e1', 'Placeholder one'))), 'kv:not_active',
  'a run the database refuses imports nothing');
update actors.actors set status = 'active' where actor_id = pg_temp.page();
select is(
  (select events_ok_at from sources.sync_state where source_key = 'jou_jordi'), null,
  'neither counts as a completed sync');

-- First completed sync: listed, not announced --------------------------------------------------
select is(pg_temp.sync(jsonb_build_array(pg_temp.ev('e1', 'Placeholder one'),
    pg_temp.ev('e2', 'Placeholder two'))), '(2,0,0)', 'the first sync imports both events');
select is(pg_temp.listed(:'m_id'), 'Placeholder one,Placeholder two',
  'both are in the events list');
select is(pg_temp.posts(), 2::bigint, 'each has its post, through which it is seen');
select is(
  (select bool_or(in_feed) from content.posts
   where author_actor_id = pg_temp.page() and subject_type = 'event'),
  false, 'the posts are kept out of the feed');
select is(pg_temp.shown(:'m_id', 'everyone'), '', 'Everyone shows neither');
select is(pg_temp.shown(:'m_id', 'following'), '', 'Following shows neither to a follower');
select is(pg_temp.shown(:'m_id', 'actor', pg_temp.page()), '', 'the page''s timeline shows neither');

-- Later syncs: only events not imported before are announced -----------------------------------
select is(pg_temp.sync(jsonb_build_array(pg_temp.ev('e1', 'Placeholder one, moved'),
    pg_temp.ev('e2', 'Placeholder two'), pg_temp.ev('e3', 'Placeholder three'))),
  '(3,0,0)', 'the next sync brings a new event');
select is(pg_temp.shown(:'m_id', 'everyone'), 'Placeholder three', 'Everyone shows the new one only');
select is(pg_temp.shown(:'m_id', 'following'), 'Placeholder three', 'so does Following');
select is(pg_temp.shown(:'m_id', 'actor', pg_temp.page()), 'Placeholder three',
  'and the page''s timeline');
select is(pg_temp.posts(), 3::bigint, 'known events get no second post');
select is(pg_temp.listed(:'m_id'),
  'Placeholder one, moved,Placeholder three,Placeholder two',
  'all three are listed, the change included');
select is(
  (select count(*) from kernel.domain_events where event_type = 'event.created'), 3::bigint,
  'every import still emits event.created');

-- A reset source starts over --------------------------------------------------------------------
update sources.sync_state set events_ok_at = null where source_key = 'jou_jordi';
select is(pg_temp.sync(jsonb_build_array(pg_temp.ev('e3', 'Placeholder three'),
    pg_temp.ev('e4', 'Placeholder four'))), '(2,0,0)', 'a sync after a reset');
select is(pg_temp.shown(:'m_id', 'everyone'), 'Placeholder three',
  'counts as a first sync: the new event is not announced, the announced one stays');
select is(pg_temp.listed(:'m_id'),
  'Placeholder four,Placeholder one, moved,Placeholder three,Placeholder two',
  'and is listed');

select * from finish();
rollback;

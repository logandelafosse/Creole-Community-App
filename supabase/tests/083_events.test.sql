-- K82: events, RSVPs, and one announcing post per event.
begin;
select plan(63);
-- The events here are years ahead.
update kernel.config set value = '36500' where key = 'events.max_days_ahead';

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

-- An event input: online in Chicago on 10 January 2030 unless `extra` says otherwise.
create function pg_temp.input(title text, extra jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('title', title, 'description', 'All welcome.',
    'starts_at', '2030-01-10T18:00:00-06:00', 'ends_at', '2030-01-10T20:00:00-06:00',
    'time_zone', 'America/Chicago', 'mode', 'online', 'online_url', 'https://example.com/m',
    'content_language', 'en') || extra
$$;

-- create_event as `account`: the result row as text, or the error.
create function pg_temp.mk(account uuid, input jsonb) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select row(c.state, c.reason)::text from api.create_event(%L) c', input))
$$;

-- The id of the event titled `title`.
create function pg_temp.ev(title text) returns uuid
language sql as $$ select event_id from events.events where events.title = ev.title $$;

-- The titles list_events gives `account`, in order, or the error.
create function pg_temp.titles(account uuid, mode text default null, grp uuid default null,
  cur text default null) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(string_agg(t.title, '','' order by t.ordinality), '''')
     from api.list_events(%L, %L, %L) with ordinality t', mode, grp, cur))
$$;

create function pg_temp.external(source_key text, external_id text, page uuid, input jsonb)
returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  select events.upsert_external(source_key, external_id, page, input, 'en')::text into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

select tests.make_member() as id \gset o_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset x_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset c_
select tests.make_member() as id \gset mu_
select tests.make_account() as id \gset gate_
select actors.actor_of(:'o_id') as id \gset oa_
select actors.actor_of(:'m_id') as id \gset ma_
select actors.actor_of(:'b_id') as id \gset ba_
select actors.actor_of(:'c_id') as id \gset ca_
select actors.actor_of(:'mu_id') as id \gset mua_
insert into graph.blocks (blocker_actor_id, blocked_actor_id)
values (:'ba_id', :'oa_id'), (:'oa_id', :'ca_id');
insert into graph.mutes (muter_actor_id, muted_actor_id) values (:'mua_id', :'oa_id');
insert into groups.groups (name, visibility, join_policy)
values ('Night Owls', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.memberships (group_id, actor_id, role)
values (:'priv_id', :'oa_id', 'owner'), (:'priv_id', :'ma_id', 'member');
select actors.upsert_organization('test', 'cal1', 'Calendar One') as id \gset page_
select actors.upsert_organization('test', 'club', 'Supper Club') as id \gset club_
insert into actors.page_roles (page_actor_id, account_id) values (:'club_id', :'o_id');

-- Schema and privileges ---------------------------------------------------------------
select has_table('events', 'events', 'events.events exists');
select has_table('events', 'rsvps', 'events.rsvps exists');
select ok(
  not has_function_privilege('authenticated', 'events.upsert_external(text,text,uuid,jsonb,text,boolean)',
    'execute')
  and has_function_privilege('service_role', 'events.upsert_external(text,text,uuid,jsonb,text,boolean)',
    'execute'),
  'only the server can import events');
select ok(
  not has_function_privilege('anon', 'api.list_events(text,uuid,text)', 'execute')
  and not has_function_privilege('anon', 'api.create_event(jsonb,uuid)', 'execute')
  and not has_function_privilege('anon', 'api.set_going(uuid,boolean)', 'execute'),
  'visitors who are not signed in cannot read or write events');

-- Creating ------------------------------------------------------------------------------
select is(pg_temp.mk(:'o_id', pg_temp.input('Supper')), '(published,)',
  'a member creates an event');
select is(
  (select count(*)::integer from content.posts p
   where p.subject_type = 'event' and p.subject_id = pg_temp.ev('Supper')), 1,
  'creating an event publishes exactly one post');
select is(
  (select row(p.author_actor_id = :'oa_id', p.account_id = :'o_id', p.state,
     p.subject_preview ->> 'title', e.post_id = p.post_id)::text
   from events.events e join content.posts p on p.subject_id = e.event_id
   where e.event_id = pg_temp.ev('Supper')),
  row(true, true, 'published', 'Supper', true)::text,
  'the announcing post is the organizer''s, previews the event, and the event points at it');
select is(
  (select array_agg(d.event_type order by d.id) from kernel.domain_events d
   where d.payload ->> 'event_id' = pg_temp.ev('Supper')::text
      or d.payload ->> 'post_id' = (select post_id::text from events.events
                                     where event_id = pg_temp.ev('Supper'))),
  '{post.published,event.created}'::text[], 'post.published and event.created go out');
select is(
  (select count(*)::integer from kernel.domain_events d
   where d.event_type = 'event.created' and d.payload::text like '%Supper%'), 0,
  'event payloads carry ids, not text');
select is(
  content.post_screening_text((select post_id from events.events
                               where event_id = pg_temp.ev('Supper'))),
  E'Supper\nAll welcome.', 'screening reads the event text through its announcing post');

-- Times: UTC with the event's zone.
select is(pg_temp.mk(:'o_id', pg_temp.input('Wall clock',
  '{"starts_at": "2030-01-10 19:00", "ends_at": "2030-01-10T21:00"}')), '(published,)',
  'a time without an offset is read in the event''s zone');
select is(
  (select row(starts_at, ends_at, time_zone)::text from events.events
   where event_id = pg_temp.ev('Wall clock')),
  row('2030-01-11 01:00:00+00'::timestamptz, '2030-01-11 03:00:00+00'::timestamptz,
      'America/Chicago')::text,
  'times are stored in UTC with the IANA zone');
select is(
  (select starts_at from events.events where event_id = pg_temp.ev('Supper')),
  '2030-01-11 00:00:00+00'::timestamptz, 'a time with an offset is kept as that instant');

-- Refusals.
select is(pg_temp.mk(:'o_id', pg_temp.input('Bad zone', '{"time_zone": "Mars/Olympus"}')),
  'kv:invalid', 'a zone not in pg_timezone_names is refused');
select is(
  (select string_agg(pg_temp.mk(:'o_id', pg_temp.input('Odd time', jsonb_build_object(
     'starts_at', t, 'ends_at', null))), ',')
   from unnest(array['infinity', 'tomorrow', '2030-01-10T18:00 PST', '2030-01-10']) t),
  'kv:invalid,kv:invalid,kv:invalid,kv:invalid',
  'only ISO 8601 date-times: not infinity, tomorrow, a zone abbreviation or a bare date');
select is(pg_temp.mk(:'o_id', pg_temp.input('Backwards',
  '{"ends_at": "2030-01-10T17:00:00-06:00"}')), 'kv:invalid', 'ends before it starts: refused');
select is(pg_temp.mk(:'o_id', pg_temp.input('No link', '{"online_url": null}')), 'kv:invalid',
  'an online event needs a link');
select is(pg_temp.mk(:'o_id', pg_temp.input('Plain link', '{"online_url": "http://example.com"}')),
  'kv:invalid', 'the link must be https');
select is(pg_temp.mk(:'o_id', pg_temp.input('Nowhere', '{"mode": "in_person"}')), 'kv:invalid',
  'an in-person event needs a place');
select is(pg_temp.mk(:'o_id', pg_temp.input('Past',
  '{"starts_at": "2020-01-10T18:00:00Z", "ends_at": null}')), 'kv:invalid',
  'an event that is over is refused');
select is(pg_temp.mk(:'o_id', pg_temp.input('No title', '{"title": " "}')), 'kv:invalid',
  'an event needs a title');
select is(pg_temp.mk(:'x_id', pg_temp.input('Not my group') || jsonb_build_object('group', :'priv_id')),
  'kv:forbidden', 'only members post events in a group');
select is(pg_temp.mk(:'x_id', pg_temp.input('Not me') || jsonb_build_object('acting_as', :'oa_id')),
  'kv:forbidden', 'a member cannot organize as someone else');
select is(pg_temp.mk(:'gate_id', pg_temp.input('Gate')), 'kv:not_active',
  'an account at the gate is refused by admit');
insert into moderation.word_filter (term, list) values ('zzheld', 'hold');
select is(pg_temp.mk(:'o_id', pg_temp.input('Zzheld night', '{"starts_at": "2030-01-11T12:00:00Z", "ends_at": null}')), '(held,held_term)',
  'a held term holds the announcing post');
select is(pg_temp.mk(:'o_id', pg_temp.input('In person',
  '{"mode": "in_person", "place": "Lafayette", "online_url": null,
    "starts_at": "2030-01-12T12:00:00Z", "ends_at": null}')), '(published,)',
  'an in-person event with a place is fine');
select is(pg_temp.mk(:'o_id', pg_temp.input('Owls only', '{"starts_at": "2030-01-13T12:00:00Z", "ends_at": null}')
  || jsonb_build_object('group', :'priv_id')),
  '(published,)', 'a group member creates an event in the group');
select is(pg_temp.mk(:'o_id', pg_temp.input('Club night', '{"starts_at": "2030-01-14T12:00:00Z",
  "ends_at": null}') || jsonb_build_object('acting_as', :'club_id', 'group', :'priv_id')),
  '(published,)', 'a member creates an event as a page they manage, in a group');
select is(
  (select row(e.organizer_actor_id = :'club_id', p.author_actor_id = :'club_id',
     p.group_id = :'priv_id')::text
   from events.events e join content.posts p on p.post_id = e.post_id
   where e.event_id = pg_temp.ev('Club night')),
  '(t,t,t)', 'the page organizes the event and announces it in the group');
select tests.make_member() as id \gset q_
select pg_temp.mk(:'q_id', pg_temp.input('Gone soon', '{"starts_at": "2030-01-15T12:00:00Z", "ends_at": null}'));
update actors.actors set status = 'inactive' where account_id = :'q_id';

-- Listing --------------------------------------------------------------------------------
select is(pg_temp.titles(:'m_id'), 'Supper,Wall clock,In person,Owls only,Club night',
  'upcoming events, soonest first; held ones only for their organizer; none by an inactive one');
select is(pg_temp.titles(:'o_id'),
  'Supper,Wall clock,Zzheld night,In person,Owls only,Club night',
  'the organizer sees their held event');
select is(
  pg_temp.as_account(:'m_id', format('select count(*)::text from api.get_event(%L)',
    pg_temp.ev('Zzheld night'))), '0', 'get_event gives nobody but the organizer a held event');
select is(pg_temp.titles(:'m_id', 'hybrid'), 'kv:invalid', 'an unknown mode is refused');
select is(pg_temp.titles(:'x_id'), 'Supper,Wall clock,In person',
  'an event in a private group is listed for members only');
select is(pg_temp.titles(:'m_id', 'in_person'), 'In person', 'mode filters');
select is(pg_temp.titles(:'m_id', null, :'priv_id'), 'Owls only,Club night', 'group filters');
select is(pg_temp.titles(:'b_id'), '', 'a member who blocked the organizer sees none of theirs');
select is(pg_temp.titles(:'c_id'), '', 'a member the organizer blocked sees none of theirs');
select is(pg_temp.titles(:'mu_id'), '', 'a member who muted the organizer sees none of theirs');
insert into moderation.hidden_subjects (subject_type, subject_id)
select 'post', post_id from events.events where event_id = pg_temp.ev('In person');
select is(pg_temp.titles(:'x_id'), 'Supper,Wall clock',
  'an event whose announcing post a moderator hid is not listed');
select is(
  pg_temp.as_account(:'x_id', format('select count(*)::text from api.get_event(%L)',
    pg_temp.ev('Owls only'))), '0', 'get_event gives a non-member nothing for a private event');
select is(pg_temp.titles(:'gate_id'), 'kv:not_active', 'an account at the gate cannot list');

-- Going ----------------------------------------------------------------------------------
select is(pg_temp.as_account(:'m_id', format('select api.set_going(%L, true)::text',
  pg_temp.ev('Supper'))), '1', 'a member says they are going; the count comes back');
select is(pg_temp.as_account(:'m_id', format('select api.set_going(%L, true)::text',
  pg_temp.ev('Supper'))), '1', 'saying it again changes nothing');
select is(
  (select count(*)::integer from kernel.domain_events
   where event_type = 'event.going' and payload ->> 'event_id' = pg_temp.ev('Supper')::text), 1,
  'one event.going for the one change');
select is(pg_temp.as_account(:'m_id', format(
  'select row(e.going_count, e.going, e.mine)::text from api.get_event(%L) e', pg_temp.ev('Supper'))),
  '(1,t,f)', 'reads carry the going count and my going');
select is(pg_temp.as_account(:'m_id', format('select api.set_going(%L, false)::text',
  pg_temp.ev('Supper'))), '0', 'a member takes it back');
select is(pg_temp.as_account(:'x_id', format('select api.set_going(%L, true)::text',
  pg_temp.ev('Owls only'))), 'kv:not_found', 'nobody goes to an event they cannot see');
select is(pg_temp.as_account(:'m_id', format('select api.set_going(%L, null)::text',
  pg_temp.ev('Supper'))), 'kv:invalid', 'going must be true or false');
select is(pg_temp.as_account(:'m_id', format('select api.set_going(%L, true)::text',
  pg_temp.ev('Owls only'))), '1', 'a group member goes to a group event');
delete from groups.memberships where group_id = :'priv_id' and actor_id = :'ma_id';
select is(pg_temp.as_account(:'m_id', format('select api.set_going(%L, false)::text',
  pg_temp.ev('Owls only'))), '0', 'an RSVP can be taken back from an event no longer seen');
select is((select count(*)::integer from events.rsvps where event_id = pg_temp.ev('Owls only')),
  0, 'and it is gone');
update events.events set state = 'cancelled' where event_id = pg_temp.ev('Wall clock');
select is(pg_temp.as_account(:'m_id', format('select api.set_going(%L, true)::text',
  pg_temp.ev('Wall clock'))), 'kv:invalid', 'nobody goes to a cancelled event');
select is(pg_temp.as_account(:'gate_id', format('select api.set_going(%L, true)::text',
  pg_temp.ev('Supper'))), 'kv:not_active', 'admit refuses an account at the gate');

-- Imports --------------------------------------------------------------------------------
select pg_temp.external('cal', 'e1', :'page_id', pg_temp.input('Imported')) as id \gset imp_
select is(pg_temp.external('cal', 'e1', :'page_id', pg_temp.input('Imported again')), :'imp_id',
  'importing the same event again updates it in place');
select is(
  (select row(count(distinct e.event_id), count(p.post_id), min(e.title),
     min(p.subject_preview ->> 'title'), bool_and(e.organizer_actor_id = :'page_id'),
     bool_and(e.account_id is null))::text
   from events.events e join content.posts p on p.subject_id = e.event_id
   where e.source_key = 'cal'),
  row(1, 1, 'Imported again', 'Imported again', true, true)::text,
  'one event and one post from the page, both showing the change');
update events.events set updated_at = '2026-01-01' where event_id = :'imp_id';
select pg_temp.external('cal', 'e1', :'page_id', pg_temp.input('Imported again'));
select is(
  (select (e.updated_at = '2026-01-01')::text || ' ' || (select string_agg(d.event_type || ':'
     || (select string_agg(k, ',' order by k) from jsonb_object_keys(d.payload) k), ' '
     order by d.id) from kernel.domain_events d where d.payload ->> 'event_id' = e.event_id::text)
   from events.events e where e.event_id = :'imp_id'),
  'true event.created:event_id,organizer_actor_id,post_id event.changed:event_id,post_id',
  'an import carries ids only, and an unchanged one writes and emits nothing');
select is(pg_temp.external('cal', 'e2', :'oa_id', pg_temp.input('By a member')), 'kv:invalid',
  'an import is organized by a page');
select pg_temp.external('cal', 'old', :'page_id', pg_temp.input('Old',
  jsonb_build_object('starts_at', to_char(now() - interval '3 days', 'YYYY-MM-DD"T"HH24:MI:SSOF'),
    'ends_at', null))) as id \gset old_
select is(pg_temp.as_account(:'m_id', format('select api.set_going(%L, true)::text', :'old_id')),
  'kv:invalid', 'nobody says they are going to an event that is over');
select pg_temp.external('cal', 'now', :'page_id', pg_temp.input('Started', jsonb_build_object(
  'starts_at', to_char(now() - interval '30 minutes', 'YYYY-MM-DD"T"HH24:MI:SSOF'),
  'ends_at', null)));
-- Supper and Imported again start at the same instant, so their order is the id tie-break.
select is((select split_part(t, ',', 1) || '|' || (select string_agg(x, ',' order by x)
             from unnest(string_to_array(t, ',')) x)
           from pg_temp.titles(:'x_id', 'online') t),
  'Started|Imported again,Started,Supper',
  'an event with no end stays listed for the default length after its start');

-- Pages: 25 more imported events; two pages with no overlap cover them all.
select is(
  (select count(*)::integer from generate_series(1, 25) i
   where pg_temp.external('cal', 'p' || i, :'page_id',
     pg_temp.input('P' || lpad(i::text, 2, '0'), jsonb_build_object(
       'starts_at', '2031-01-01T00:00:00Z'::timestamptz + make_interval(hours => i),
       'ends_at', null))) ~ '^[0-9a-f-]{36}$'),
  25, 'importing 25 events');
select pg_temp.as_account(:'x_id',
  'select next_cursor from api.list_events(null, null, null) offset 19') as id \gset cur_
select is(
  (select row(count(*), count(distinct t))::text from (
     select unnest(string_to_array(pg_temp.titles(:'x_id'), ','))
     union all select unnest(string_to_array(pg_temp.titles(:'x_id', null, null, :'cur_id'), ','))
   ) t (t)),
  row(28, 28)::text, 'the next page carries on after the first, with nothing twice and nothing missed');
select is(pg_temp.titles(:'x_id', null, null, 'not-a-cursor'), 'kv:invalid',
  'a cursor the server did not make is refused');

select * from finish();
rollback;

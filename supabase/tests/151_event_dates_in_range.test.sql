-- 0121: an event's dates are near today, however it is written, and the list pages over any date.
begin;
select plan(20);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
-- A time `days` from now, in the event's zone.
create function pg_temp.at(days numeric) returns text language sql as $$
  select to_char(now() + days * interval '24 hours', 'YYYY-MM-DD"T"HH24:MI:SSOF') $$;
create function pg_temp.input(title text, starts text, ends text) returns jsonb language sql as $$
  select jsonb_build_object('title', title, 'starts_at', starts, 'ends_at', ends,
    'time_zone', 'America/Chicago', 'mode', 'in_person', 'place', 'The hall',
    'content_language', 'en') $$;
create function pg_temp.mk(account uuid, title text, starts text, ends text default null) returns text
language sql as $$
  select pg_temp.as_account(account, format('select state from api.create_event(%L)',
    pg_temp.input(title, starts, ends))) $$;
create function pg_temp.upd(account uuid, title text, patch jsonb) returns text language sql as $$
  select pg_temp.as_account(account, format('select state from api.update_event(%L, %L)',
    (select event_id from events.events e where e.title = upd.title), patch)) $$;

select tests.make_member() as id \gset o_

-- Creating.
select is(pg_temp.mk(:'o_id', 'Soon', pg_temp.at(1)), 'published', 'an event tomorrow');
select is(pg_temp.mk(:'o_id', 'Festival', pg_temp.at(300), pg_temp.at(303)), 'published',
  'a three-day festival next year');
select is(pg_temp.mk(:'o_id', 'Running', pg_temp.at(-20), pg_temp.at(5)), 'published',
  'an event that is on');
select is(pg_temp.mk(:'o_id', 'Month', pg_temp.at(1), pg_temp.at(31.9)), 'published', 'a month long');
select is(pg_temp.mk(:'o_id', 'Far', pg_temp.at(729)), 'published', 'almost two years ahead');
select is(pg_temp.mk(:'o_id', 'x', pg_temp.at(731)), 'kv:invalid', 'more than two years ahead');
select is(pg_temp.mk(:'o_id', 'x', pg_temp.at(1), pg_temp.at(33)), 'kv:invalid', 'more than 31 days long');
select is(pg_temp.mk(:'o_id', 'x', pg_temp.at(-32), pg_temp.at(-0.5)), 'kv:invalid', 'over');
select is(pg_temp.mk(:'o_id', 'x', pg_temp.at(-32), pg_temp.at(1)), 'kv:invalid',
  'started more than 31 days ago');
select is(pg_temp.mk(:'o_id', 'x', '0001-01-02T00:00', '9999-12-30T00:00'), 'kv:invalid',
  'from the first year to the last');

-- Changing.
select is(pg_temp.upd(:'o_id', 'Soon', jsonb_build_object('starts_at', pg_temp.at(731))),
  'kv:invalid', 'moved more than two years ahead');
select is(pg_temp.upd(:'o_id', 'Soon', jsonb_build_object('ends_at', pg_temp.at(40))),
  'kv:invalid', 'made more than 31 days long');
select is(pg_temp.upd(:'o_id', 'Soon', jsonb_build_object('starts_at', pg_temp.at(30))),
  'published', 'moved to next month');

-- An event saved before the rule: still edited, but its times only into the range.
alter table events.events disable trigger events_check_times;
update events.events set ends_at = now() + interval '90 days' where title = 'Running';
alter table events.events enable trigger events_check_times;
select is(pg_temp.upd(:'o_id', 'Running', '{"place": "The porch"}'), 'published',
  'a long event saved earlier takes a new place');
select is(pg_temp.upd(:'o_id', 'Running', jsonb_build_object('ends_at', pg_temp.at(60))),
  'kv:invalid', 'but not a new end as far off');
select is(pg_temp.upd(:'o_id', 'Running', jsonb_build_object('ends_at', pg_temp.at(5))),
  'published', 'only one in range');

-- Importing: one out of range is skipped, the rest come in.
grant execute on all functions in schema pg_temp to public;
select tests.set_service();
select is(
  (select row(synced, past, skipped)::text from api.sync_events('jou_jordi', jsonb_build_array(
    pg_temp.input('Imported', pg_temp.at(3), null) || '{"external_id": "a"}',
    pg_temp.input('Endless', '0001-01-02T00:00', '9999-12-30T00:00') || '{"external_id": "b"}',
    pg_temp.input('Gone', pg_temp.at(-40), null) || '{"external_id": "c"}'))),
  '(1,1,1)', 'an import takes one, passes over one that is over and skips one out of range');
select tests.reset_role();

-- Paging over starts of any date, some the same and some a microsecond apart.
alter table events.events disable trigger events_check_times;
insert into events.events (organizer_actor_id, account_id, title, starts_at, ends_at, time_zone, mode, place)
select actors.actor_of(:'o_id'), :'o_id', 'Old ' || i, t, now() + interval '1 day',
       'America/Chicago', 'in_person', 'Hall'
from generate_series(1, 45) i,
  lateral (select case when i <= 20 then '0044-03-15 12:00:00.000001 BC'::timestamptz
                         + i * interval '1 microsecond'
                       when i <= 30 then '1969-07-20 20:17:40.123457+00'
                       else '1492-10-12 02:00:00.000003+00' end) x (t);
insert into events.events (organizer_actor_id, account_id, title, starts_at, time_zone, mode, place)
select actors.actor_of(:'o_id'), :'o_id', 'Late ' || i,
       '9998-12-30 01:02:03.000001+00'::timestamptz + i * interval '1 microsecond',
       'America/Chicago', 'in_person', 'Hall'
from generate_series(1, 25) i;
alter table events.events enable trigger events_check_times;
do $$
declare e events.events;
begin
  for e in select * from events.events where post_id is null loop
    update events.events x set post_id = (select p.post_id from content.publish_member_subject_post(
      e.account_id, e.organizer_actor_id, 'event', e.event_id, events.preview(e), null, 'en', null) p)
    where x.event_id = e.event_id;
  end loop;
end $$;
create function pg_temp.pages(account uuid) returns text language plpgsql as $$
declare
  cur text;
  seen uuid[] := '{}';
  page uuid[];
  pages integer := 0;
begin
  perform tests.set_member(account);
  loop
    select array_agg(event_id order by ordinality), max(next_cursor) into page, cur
    from api.list_events(cursor => cur) with ordinality;
    seen := seen || page; pages := pages + 1;
    exit when cur is null or pages > 9;
  end loop;
  perform tests.reset_role();
  return format('%s pages, %s rows, %s events, in order: %s', pages, cardinality(seen),
    (select count(distinct x) from unnest(seen) x),
    (seen = array(select e.event_id from events.events e where events.ends(e.starts_at, e.ends_at) >= now()
                 order by e.starts_at, e.event_id))::text);
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
select is(pg_temp.pages(:'o_id'), '4 pages, 76 rows, 76 events, in order: true',
  'every page follows, with each event once');
select is(pg_temp.as_account(:'o_id',
  'select count(*)::text from api.list_events(cursor => ''--1_00000000-0000-0000-0000-000000000000'')'),
  'kv:invalid', 'a cursor that is no cursor is still refused');
select is(pg_temp.as_account(:'o_id', format(
  'select count(*)::text from api.list_events(cursor => ''-%s_00000000-0000-0000-0000-000000000000'')',
  repeat('9', 18))), 'kv:invalid', 'and so is one from before any date there is');

select * from finish();
rollback;

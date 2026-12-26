-- 0120: a member's events wait for review as their posts do, and each account can create a
-- set number a day.
begin;
select plan(40);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.mk(account uuid, title text, extra jsonb default '{}') returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select row(c.state, c.reason)::text from api.create_event(%L) c',
    jsonb_build_object('title', title, 'description', 'All welcome.',
      'starts_at', to_char(now() + interval '9 days', 'YYYY-MM-DD"T"HH24:MI:SSOF'),
      'time_zone', 'America/Chicago', 'mode', 'online', 'online_url', 'https://example.com/m',
      'content_language', 'en') || extra)) $$;
create function pg_temp.ev(title text) returns uuid language sql as $$
  select event_id from events.events where events.title = ev.title $$;
create function pg_temp.post_of(event uuid) returns uuid language sql as $$
  select post_id from events.events where event_id = post_of.event $$;
create function pg_temp.upd(account uuid, event uuid, patch jsonb) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select row(u.state, u.reason)::text from api.update_event(%L, %L) u', event, patch)) $$;
create function pg_temp.cancel(account uuid, event uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.cancel_event(%L)) x', event)) $$;
create function pg_temp.go(account uuid, event uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select api.set_going(%L, true)::text', event)) $$;
create function pg_temp.titles(account uuid) returns text language sql as $$
  select pg_temp.as_account(account,
    'select coalesce(string_agg(title, '','' order by title), '''') from api.list_events()') $$;
create function pg_temp.feed(account uuid) returns text language sql as $$
  select pg_temp.as_account(account,
    'select coalesce(string_agg(subject_preview ->> ''title'', '','' order by subject_preview ->> ''title''), '''')
     from api.get_timeline(''everyone'') where subject_type = ''event''') $$;
create function pg_temp.case_of(event uuid) returns uuid language sql as $$
  select case_id from moderation.cases
  where subject_id = pg_temp.post_of(case_of.event) and state = 'open' $$;
create function pg_temp.publish(account uuid, event uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select api.act(%L, ''restore'', ''Fine'') is not null',
    jsonb_build_object('case_id', c, 'seen', (select max(taken_at) from moderation.evidence
                                              where case_id = c))))
  from pg_temp.case_of(publish.event) c $$;
-- Delivers what waits, and says who has a notice of `type` about `event` (one each).
create temp table people (label text primary key, id uuid not null);
create function pg_temp.told(type text, event uuid) returns text language plpgsql as $$
declare i bigint;
begin
  for i in select d.id from kernel.domain_events d where d.event_type like 'event.%'
           and not exists (select from notifications.delivered_events x where x.event_id = d.id)
           order by d.id loop
    perform notifications.deliver(i);
  end loop;
  return (select coalesce(string_agg(p.label, ',' order by p.label), '')
          from notifications.notifications n join people p on p.id = n.recipient_account_id
          where n.type = told.type and n.subject_id = told.event);
end $$;

select tests.make_member() as id \gset o_
select tests.make_member() as id \gset g_
select tests.make_member() as id \gset n_
select tests.make_member() as id \gset m_
insert into people values ('o', :'o_id'), ('g', :'g_id'), ('n', :'n_id'), ('m', :'m_id');
insert into identity.roles (account_id, role) values (:'m_id', 'moderator');
update identity.accounts set created_at = now() - interval '60 days';

-- Before any warning: up at once.
select is(pg_temp.mk(:'o_id', 'Supper'), '(published,)', 'an event is up at once');
select is(pg_temp.go(:'g_id', pg_temp.ev('Supper')), '1', 'and someone is going');

-- After a warning.
insert into moderation.sanctions (account_id, kind) values (:'o_id', 'warning');
select is(pg_temp.as_account(:'o_id', format(
    'select row(state, reason)::text from api.create_post(%L, ''en'', ''Hello'')',
    actors.actor_of(:'o_id'))), '(held,held_for_review)', 'after a warning a post waits');
select is(pg_temp.mk(:'o_id', 'Dance'), '(held,held_for_review)', 'and so does an event');
select is(array[pg_temp.titles(:'o_id'), pg_temp.titles(:'n_id')], array['Dance,Supper', 'Supper'],
  'only its organizer finds it among the events');
select is(array[pg_temp.feed(:'o_id'), pg_temp.feed(:'n_id')], array['Supper', 'Supper'],
  'and, as with a held post, the feed has it for nobody');
select is(pg_temp.go(:'n_id', pg_temp.ev('Dance')), 'kv:not_found', 'nobody else can say they are going');
select is(pg_temp.as_account(:'m_id', 'select string_agg(case_id::text, '','') from api.list_queue(''global'')
    where subject_id = ' || quote_literal(pg_temp.post_of(pg_temp.ev('Dance')))),
  pg_temp.case_of(pg_temp.ev('Dance'))::text, 'a moderator finds it in the queue');
select is(
  (select snapshot ->> 'text' from moderation.evidence where case_id = pg_temp.case_of(pg_temp.ev('Dance'))),
  E'Dance\nAll welcome.\nhttps://example.com/m', 'with its text and link');
select is(pg_temp.publish(:'m_id', pg_temp.ev('Dance')), 'true', 'publishes it');
select is(array[pg_temp.titles(:'n_id'), pg_temp.feed(:'n_id')], array['Dance,Supper', 'Dance,Supper'],
  'and everyone sees it');
select is(pg_temp.told('event_changed', pg_temp.ev('Dance')), '', 'nobody was going, so nobody is told');

-- Changes.
select is(pg_temp.upd(:'o_id', pg_temp.ev('Supper'), jsonb_build_object('starts_at',
    to_char(now() + interval '10 days', 'YYYY-MM-DD"T"HH24:MI:SSOF'))), '(published,)',
  'a new time does not wait');
select is(pg_temp.told('event_changed', pg_temp.ev('Supper')), 'g', 'and the people going are told');
delete from notifications.notifications;
select is(pg_temp.upd(:'o_id', pg_temp.ev('Supper'), '{"online_url": "https://example.com/new"}'),
  '(held,held_for_review)', 'a new link waits');
select is(pg_temp.publish(:'m_id', pg_temp.ev('Supper')), 'true', 'until a moderator publishes it');
select is(pg_temp.told('event_changed', pg_temp.ev('Supper')), 'g', 'and then the people going are told');
delete from notifications.notifications;
select is(pg_temp.upd(:'o_id', pg_temp.ev('Supper'), '{"description": "Bring rice."}'),
  '(held,held_for_review)', 'a new description waits');
select is(pg_temp.titles(:'g_id'), 'Dance', 'out of sight of the people going');
select is(pg_temp.told('event_changed', pg_temp.ev('Supper')), '', 'who are not told of it yet');
select is(pg_temp.cancel(:'o_id', pg_temp.ev('Supper')), 'ok', 'the event is called off meanwhile');
select is(pg_temp.told('event_cancelled', pg_temp.ev('Supper')), '', 'still nothing they could open');
select is(pg_temp.publish(:'m_id', pg_temp.ev('Supper')), 'true', 'once its post is published');
select is(array[pg_temp.told('event_cancelled', pg_temp.ev('Supper')),
                pg_temp.told('event_changed', pg_temp.ev('Supper'))], array['g', ''],
  'they are told it is cancelled');

-- A member with no warning: a new link does not send the event back to screening.
select pg_temp.mk(:'n_id', 'Porch');
update content.posts set screening_state = 'passed' where post_id = pg_temp.post_of(pg_temp.ev('Porch'));
select pg_temp.upd(:'n_id', pg_temp.ev('Porch'), '{"online_url": "https://example.com/p"}') as porch \gset
select is(:'porch' || (select screening_state from content.posts
                       where post_id = pg_temp.post_of(pg_temp.ev('Porch'))),
  '(published,)passed', 'without a warning a new link is up at once');

-- An event that is over by the time its post is published.
select tests.make_member() as id \gset q_
select pg_temp.mk(:'q_id', 'Fair');
select pg_temp.go(:'g_id', pg_temp.ev('Fair'));
insert into moderation.sanctions (account_id, kind) values (:'q_id', 'warning');
select is(pg_temp.upd(:'q_id', pg_temp.ev('Fair'), '{"description": "Bring a chair."}'),
  '(held,held_for_review)', 'a change to another event waits');
update events.events set starts_at = now() - interval '3 days' where event_id = pg_temp.ev('Fair');
select max(id) as id from kernel.domain_events \gset last_
select is(pg_temp.publish(:'m_id', pg_temp.ev('Fair')), 'true', 'until it is over');
select is(
  (select string_agg(event_type, ',' order by event_type) from kernel.domain_events
   where id > :last_id and (event_type like 'event.%' or event_type = 'post.published')),
  'post.published', 'and then the people who were going are told nothing');

-- How many a day, by tier --------------------------------------------------------------------
select results_eq($$select t, l.max_count, l.period_seconds
  from unnest(array['low', 'new', 'standard']) t, moderation.limit_for('create_event', t) l$$,
  $$values ('low', 3, 86400), ('new', 10, 86400), ('standard', 20, 86400)$$, 'the limits');
create function pg_temp.many(account uuid, n integer) returns text language sql as $$
  select string_agg(distinct pg_temp.mk(account, 'E' || i), ' ') from generate_series(1, n) i $$;
-- o has made two today.
select is(pg_temp.many(:'o_id', 1), '(held,held_for_review)', 'the third in a day after a warning');
select is(pg_temp.many(:'o_id', 1), 'kv:rate_limited', 'the fourth is refused');
select is(pg_temp.upd(:'o_id', pg_temp.ev('Dance'), '{"title": "Dance!"}'), '(held,held_for_review)',
  'changing one is not limited');
select is(pg_temp.go(:'o_id', pg_temp.ev('Porch')), '1', 'nor is going to one');
select is(pg_temp.cancel(:'o_id', pg_temp.ev('Dance!')), 'ok', 'nor calling one off');
update events.events set created_at = now() - interval '25 hours' where account_id = :'o_id';
select is(pg_temp.many(:'o_id', 1), '(held,held_for_review)', 'the next day there is room again');

select tests.make_member() as id \gset w_
select is(pg_temp.many(:'w_id', 10), '(published,)', 'a new member makes ten');
select is(pg_temp.many(:'w_id', 1), 'kv:rate_limited', 'and no more that day');
select tests.make_member() as id \gset s_
update identity.accounts set created_at = now() - interval '60 days' where account_id = :'s_id';
select is(pg_temp.many(:'s_id', 20), '(published,)', 'another member makes twenty');
select is(pg_temp.many(:'s_id', 1), 'kv:rate_limited', 'and no more that day');
select is(pg_temp.mk(:'s_id', 'x', '{"time_zone": "Nowhere"}'), 'kv:invalid',
  'a wrong field is still named first');

select * from finish();
rollback;

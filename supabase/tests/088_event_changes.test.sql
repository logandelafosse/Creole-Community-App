-- K85: change, cancel, and remind. The organizer changes or cancels an event;
-- people going get one notice per change and one reminder before the start.
begin;
select plan(72);
-- The events here are years ahead.
update kernel.config set value = '36500' where key = 'events.max_days_ahead';

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  if account is null then perform tests.set_service(); else perform tests.set_member(account); end if;
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- An event input: online, one evening in January 2030, unless `extra` says otherwise.
create function pg_temp.input(title text, extra jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('title', title, 'description', 'All welcome.',
    'starts_at', '2030-01-10T18:00:00-06:00', 'ends_at', '2030-01-10T20:00:00-06:00',
    'time_zone', 'America/Chicago', 'mode', 'online', 'online_url', 'https://example.com/m',
    'content_language', 'en') || extra
$$;

-- An input starting `mins` minutes from now, with no end.
create function pg_temp.soon(title text, mins integer) returns jsonb
language sql as $$
  select pg_temp.input(title, jsonb_build_object('ends_at', null, 'starts_at',
    to_char(now() + make_interval(mins => mins), 'YYYY-MM-DD"T"HH24:MI:SSOF')))
$$;

create function pg_temp.mk(account uuid, input jsonb) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select c.state from api.create_event(%L) c', input))
$$;

create function pg_temp.ev(title text) returns uuid
language sql as $$ select event_id from events.events where events.title = ev.title $$;

-- update_event as `account`: (post state, reason), or the error.
create function pg_temp.upd(account uuid, event uuid, patch jsonb) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select row(u.state, u.reason)::text from api.update_event(%L, %L) u', event, patch))
$$;

create function pg_temp.cancel(account uuid, event uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.cancel_event(%L)) x', event))
$$;

create function pg_temp.go(account uuid, event uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.set_going(%L, true)::text', event))
$$;

-- The domain events of `type` about `event`.
create function pg_temp.emitted(type text, event uuid) returns integer
language sql as $$
  select count(*)::integer from kernel.domain_events d
  where d.event_type = emitted.type and d.payload ->> 'event_id' = emitted.event::text
$$;

-- Deliver every undelivered event.* domain event, as the server.
create function pg_temp.deliver() returns integer
language plpgsql as $$
declare
  ids bigint[] := array(
    select d.id from kernel.domain_events d
    where d.event_type like 'event.%'
      and not exists (select from notifications.delivered_events x where x.event_id = d.id)
    order by d.id);
  i bigint;
  made integer := 0;
begin
  perform tests.set_service();
  foreach i in array ids loop
    made := made + api.deliver_notifications(i);
  end loop;
  perform tests.reset_role();
  return made;
end $$;

-- Who has a notification of `type` about `event`, by label, with counts above one.
create temp table people (label text primary key, id uuid not null);
create function pg_temp.told(type text, event uuid) returns text
language sql as $$
  select coalesce(string_agg(p.label || case when x.n > 1 then '*' || x.n else '' end, ','
                             order by p.label), '')
  from (select n.recipient_account_id as id, count(*) as n
        from notifications.notifications n
        where n.type = told.type and n.subject_id = told.event
        group by 1) x
  join people p on p.id = x.id
$$;

create function pg_temp.scan() returns text
language sql as $$ select pg_temp.as_account(null, 'select events.scan_reminders()::text') $$;

-- People: organizer o, co-manager k of o's page, members going (g, h, bl who
-- will block o, mu who will mute o, off who turns change notices off, grp in
-- the private group), and n who is not going.
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset k_
select tests.make_member() as id \gset g_
select tests.make_member() as id \gset h_
select tests.make_member() as id \gset bl_
select tests.make_member() as id \gset mu_
select tests.make_member() as id \gset off_
select tests.make_member() as id \gset grp_
select tests.make_member() as id \gset n_
select tests.make_account() as id \gset gate_
insert into people values ('o', :'o_id'), ('k', :'k_id'), ('g', :'g_id'), ('h', :'h_id'),
  ('bl', :'bl_id'), ('mu', :'mu_id'), ('off', :'off_id'), ('grp', :'grp_id'), ('n', :'n_id');
select actors.actor_of(:'o_id') as id \gset oa_
select actors.upsert_organization('test', 'club', 'Supper Club') as id \gset club_
select actors.upsert_organization('test', 'cal', 'Calendar') as id \gset cal_
insert into actors.page_roles (page_actor_id, account_id) values (:'club_id', :'o_id'),
  (:'club_id', :'k_id'), (:'cal_id', :'o_id');
insert into groups.groups (name, visibility, join_policy)
values ('Night Owls', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.memberships (group_id, actor_id, role)
values (:'priv_id', :'oa_id', 'owner'), (:'priv_id', actors.actor_of(:'grp_id'), 'member');
insert into notifications.preferences (account_id, type, "on")
values (:'off_id', 'event_changed', false);

select pg_temp.mk(:'o_id', pg_temp.input('Supper'));
select pg_temp.mk(:'o_id', pg_temp.input('Club night', jsonb_build_object('acting_as', :'club_id')));
select pg_temp.mk(:'o_id', pg_temp.input('Owls', jsonb_build_object('group', :'priv_id')));
select pg_temp.go(p.id, pg_temp.ev('Supper')) from people p where p.label in ('o', 'g', 'h', 'bl', 'mu', 'off');
select pg_temp.go(:'g_id', pg_temp.ev('Club night'));
select pg_temp.go(:'grp_id', pg_temp.ev('Owls'));
insert into graph.blocks (blocker_actor_id, blocked_actor_id)
values (actors.actor_of(:'bl_id'), :'oa_id');
insert into graph.mutes (muter_actor_id, muted_actor_id) values (actors.actor_of(:'mu_id'), :'oa_id');

-- Schema and privileges ---------------------------------------------------------------
select has_table('events', 'reminders', 'events.reminders exists');
select ok(
  (select relrowsecurity from pg_class where oid = 'events.reminders'::regclass)
  and not has_table_privilege('authenticated', 'events.reminders', 'select'),
  'reminders have RLS and members cannot read them');
select ok(
  not has_function_privilege('anon', 'api.update_event(uuid,jsonb)', 'execute')
  and not has_function_privilege('anon', 'api.cancel_event(uuid)', 'execute')
  and has_function_privilege('authenticated', 'api.update_event(uuid,jsonb)', 'execute')
  and has_function_privilege('authenticated', 'api.cancel_event(uuid)', 'execute'),
  'members, not visitors, may call update_event and cancel_event');
select ok(
  not has_function_privilege('authenticated', 'events.scan_reminders()', 'execute')
  and has_function_privilege('service_role', 'events.scan_reminders()', 'execute'),
  'only the server runs the reminder scan');
select is(
  (select string_agg(type || ':' || default_on, ',' order by type)
   from notifications.notification_types where type like 'event%'),
  'event_cancelled:true,event_changed:true,event_reminder:true',
  'the three event notification types are on by default');
select is(kernel.config_int('events.reminder_lead_minutes', 0), 60,
  'the reminder lead time is a config placeholder of 60 minutes');
select ok(exists (select from kernel.write_rpcs where object = 'api.cancel_event(uuid)')
  and exists (select from kernel.write_rpcs where object = 'events.cancel_event(uuid,uuid)'),
  'cancel_event is checked as a write RPC');

-- Changing --------------------------------------------------------------------------------
select is(pg_temp.upd(:'n_id', pg_temp.ev('Supper'), '{"title": "Mine now"}'), 'kv:forbidden',
  'someone who sees the event but does not organize it cannot change it');
select is(pg_temp.upd(:'n_id', pg_temp.ev('Owls'), '{"title": "Mine now"}'), 'kv:not_found',
  'nor one they cannot see');
select is(pg_temp.upd(:'gate_id', pg_temp.ev('Supper'), '{"title": "Gate"}'), 'kv:not_active',
  'admit runs first');
select is(pg_temp.as_account(:'o_id', format('select count(*)::text from api.update_event(%L, %L)',
  gen_random_uuid(), '{"title": "x"}')), 'kv:not_found', 'an unknown event is not found');
select is(pg_temp.upd(null, pg_temp.ev('Supper'), '{"title": "x"}')
    || pg_temp.cancel(null, pg_temp.ev('Supper')),
  'kv:unauthenticatedkv:unauthenticated', 'both need a signed-in caller');
select is(pg_temp.emitted('event.changed', pg_temp.ev('Supper')), 0, 'no change notice yet');

select is(pg_temp.upd(:'o_id', pg_temp.ev('Supper'),
    '{"title": "Late supper", "description": "Bring a dish.", "starts_at": "2030-01-10T19:00:00-06:00"}'),
  '(published,)', 'the organizer changes three fields at once');
select is(
  (select row(e.title, e.description, e.starts_at, e.ends_at, e.mode)::text
   from events.events e where e.event_id = pg_temp.ev('Late supper')),
  row('Late supper', 'Bring a dish.', '2030-01-11 01:00:00+00'::timestamptz,
      '2030-01-11 02:00:00+00'::timestamptz, 'online')::text,
  'the changed fields are saved and the others kept');
select is(pg_temp.emitted('event.changed', pg_temp.ev('Late supper')), 1,
  'one event.changed for the call, not one per field');
select is(
  (select string_agg(k, ',' order by k) from kernel.domain_events d, jsonb_object_keys(d.payload) k
   where d.event_type = 'event.changed' and d.payload ->> 'event_id' = pg_temp.ev('Late supper')::text),
  'event_id,organizer_actor_id,post_id', 'the change notice carries ids only');
select is(
  (select row(p.subject_preview ->> 'title', p.screening_state, p.state)::text
   from content.posts p join events.events e on e.post_id = p.post_id
   where e.event_id = pg_temp.ev('Late supper')),
  row('Late supper', 'pending', 'published')::text,
  'the announcing post shows the change and goes back to screening');
select is(
  (select count(*)::integer from kernel.domain_events d join events.events e
     on d.payload ->> 'post_id' = e.post_id::text
   where d.event_type = 'post.edited' and e.event_id = pg_temp.ev('Late supper')),
  1, 'post.edited sends the new text to screen-content');

select is(pg_temp.upd(:'o_id', pg_temp.ev('Late supper'), '{"title": "Late supper"}'),
  '(published,)', 'a patch that changes nothing is accepted');
select is(pg_temp.emitted('event.changed', pg_temp.ev('Late supper')), 1,
  'and tells nobody');
select is(pg_temp.upd(:'o_id', pg_temp.ev('Late supper'), '{"organizer": "x"}'), 'kv:invalid',
  'an unknown field is refused');
select is(pg_temp.upd(:'o_id', pg_temp.ev('Late supper'), '{"title": 5}'), 'kv:invalid',
  'a field that is not text is refused');
select is(pg_temp.upd(:'o_id', pg_temp.ev('Late supper'), '{"title": " "}'), 'kv:invalid',
  'the title cannot go blank');
select is(pg_temp.upd(:'o_id', pg_temp.ev('Late supper'), '{"mode": "in_person"}'), 'kv:invalid',
  'an in-person event needs a place');
select is(pg_temp.upd(:'o_id', pg_temp.ev('Late supper'),
    '{"starts_at": "2020-01-10T18:00:00Z", "ends_at": null}'),
  'kv:invalid', 'an event cannot be moved into the past');
select is(pg_temp.upd(:'o_id', pg_temp.ev('Late supper'), '{"mode": "in_person", "place": "The hall"}'),
  '(published,)', 'switching to in person with a place works');
select is(
  (select row(e.place, e.online_url)::text from events.events e
   where e.event_id = pg_temp.ev('Late supper')),
  row('The hall', null::text)::text, 'and drops the online link');
insert into moderation.word_filter (term, list) values ('zzheld', 'hold');
select is(pg_temp.upd(:'o_id', pg_temp.ev('Club night'), '{"description": "zzheld"}'),
  '(held,held_term)', 'a held term in a change holds the announcing post');
select is(pg_temp.upd(:'k_id', pg_temp.ev('Club night'), '{"title": "Club supper"}'),
  '(held,)', 'a co-manager of the organizing page changes the page''s event; the hold stays');

-- Delivery --------------------------------------------------------------------------------
select is(pg_temp.deliver() > 0, true, 'the change notices are delivered');
select is(pg_temp.told('event_changed', pg_temp.ev('Late supper')), 'g,h',
  'going members get one notice each for the call; the organizer, a blocker, a muter, one '
  'with the type off, and those not going get none');
select is(
  (select row(n.actor_id = :'oa_id', n.subject_type, n.params ->> 'event_id' = n.subject_id::text,
     n.params ? 'post_id')::text
   from notifications.notifications n
   where n.type = 'event_changed' and n.recipient_account_id = :'g_id'
     and n.subject_id = pg_temp.ev('Late supper')),
  row(true, 'event', true, true)::text, 'the notice names the organizer and the event by id');
select is(pg_temp.told('event_changed', pg_temp.ev('Club supper')), '',
  'nobody is told of a change while the announcing post is held');
select is(pg_temp.deliver(), 0, 'delivering again makes nothing new');

update notifications.notifications set seen_at = now() where recipient_account_id = :'g_id';
select pg_temp.upd(:'o_id', pg_temp.ev('Late supper'), '{"place": "The big hall"}');
select pg_temp.deliver();
select is(pg_temp.told('event_changed', pg_temp.ev('Late supper')), 'g*2,h',
  'a later change is a new notice once the first is seen');

delete from groups.memberships where actor_id = actors.actor_of(:'grp_id');
select pg_temp.upd(:'o_id', pg_temp.ev('Owls'), '{"title": "Owls late"}');
select pg_temp.deliver();
select is(pg_temp.told('event_changed', pg_temp.ev('Owls late')), '',
  'a member who can no longer see the event is not told');
delete from groups.memberships where group_id = :'priv_id' and actor_id = :'oa_id';
select is(pg_temp.upd(:'o_id', pg_temp.ev('Owls late'), '{"title": "Owls"}')
    || pg_temp.cancel(:'o_id', pg_temp.ev('Owls late')), 'kv:forbiddenok',
  'an organizer removed from the group cannot change the event but may still cancel it');

-- Imports: the source keeps them; their changes still reach people going.
select events.upsert_external('cal', 'e1', :'cal_id', pg_temp.input('Imported'), 'en') as id \gset imp_
select pg_temp.go(:'h_id', :'imp_id');
select is(pg_temp.upd(:'o_id', :'imp_id', '{"title": "Mine"}'), 'kv:forbidden',
  'an imported event cannot be changed in the app, even by its page''s manager');
select is(pg_temp.cancel(:'o_id', :'imp_id'), 'kv:forbidden', 'nor cancelled');
select events.upsert_external('cal', 'e1', :'cal_id', pg_temp.input('Imported again'), 'en');
select pg_temp.deliver();
select is(pg_temp.told('event_changed', :'imp_id'), 'h',
  'a change from the source reaches the members going');

-- Cancelling ------------------------------------------------------------------------------
select is(pg_temp.cancel(:'n_id', pg_temp.ev('Late supper')), 'kv:forbidden',
  'only the organizer cancels');
select is(pg_temp.cancel(:'gate_id', pg_temp.ev('Late supper')), 'kv:not_active',
  'admit runs first on a cancel too');
select is(pg_temp.cancel(:'o_id', pg_temp.ev('Late supper')), 'ok', 'the organizer cancels');
select is(
  (select row(e.state, p.subject_preview ->> 'state', p.state)::text
   from events.events e join content.posts p on p.post_id = e.post_id
   where e.event_id = pg_temp.ev('Late supper')),
  row('cancelled', 'cancelled', 'published')::text,
  'the event and its post''s preview show it as cancelled');
select is(pg_temp.emitted('event.cancelled', pg_temp.ev('Late supper')), 1,
  'event.cancelled goes out');
select is(pg_temp.cancel(:'o_id', pg_temp.ev('Late supper')), 'ok', 'cancelling again is fine');
select is(pg_temp.emitted('event.cancelled', pg_temp.ev('Late supper')), 1,
  'and tells nobody again');
select is(
  (select string_agg(distinct k, ',' order by k) from kernel.domain_events d,
     jsonb_object_keys(d.payload) k where d.event_type = 'event.cancelled'),
  'event_id,organizer_actor_id,post_id', 'the cancel notice carries ids only');
select is(pg_temp.as_account(:'g_id',
    'select coalesce(string_agg(title, '',''), '''') from api.list_events()'),
  'Imported again', 'a cancelled event leaves the upcoming list');
select is(pg_temp.as_account(:'g_id', format('select state from api.get_event(%L)',
    pg_temp.ev('Late supper'))),
  'cancelled', 'and opens as cancelled');
select is(pg_temp.upd(:'o_id', pg_temp.ev('Late supper'), '{"title": "Back on"}'), 'kv:invalid',
  'a cancelled event cannot be changed');
select pg_temp.mk(:'o_id', pg_temp.soon('Done', 30));
update events.events set starts_at = now() - interval '3 hours', ends_at = now() - interval '2 hours'
where event_id = pg_temp.ev('Done');
select is(pg_temp.upd(:'o_id', pg_temp.ev('Done'), '{"title": "Again"}')
    || pg_temp.cancel(:'o_id', pg_temp.ev('Done')), 'kv:invalidkv:invalid',
  'a finished event can be neither changed nor cancelled');
select pg_temp.deliver();
select is(pg_temp.told('event_cancelled', pg_temp.ev('Late supper')), 'g,h,off',
  'going members are told of the cancellation (change notices off do not stop it)');
select is(pg_temp.as_account(:'g_id', format('select mine::text from api.get_event(%L)',
    pg_temp.ev('Late supper'))) || pg_temp.as_account(:'o_id', format(
    'select mine::text from api.get_event(%L)', pg_temp.ev('Late supper')))
  || (select r.mine::text from events.event_rows(:'k_id', array[pg_temp.ev('Club supper')]) r),
  'falsetruetrue', 'mine says who may manage an event, the page''s co-managers included');

-- Reminders -------------------------------------------------------------------------------
select pg_temp.mk(:'o_id', pg_temp.soon('Soon', 30));
select pg_temp.mk(:'o_id', pg_temp.soon('Later', 90));
select pg_temp.mk(:'o_id', pg_temp.soon('Empty', 30));
select pg_temp.mk(:'o_id', pg_temp.soon('Called off', 30));
select pg_temp.go(p.id, pg_temp.ev(t)) from people p, unnest(array['Soon', 'Later', 'Called off']) t
where p.label in ('g', 'h');
select pg_temp.go(:'n_id', pg_temp.ev('Later'));
select pg_temp.cancel(:'o_id', pg_temp.ev('Called off')) = 'ok';
insert into notifications.preferences (account_id, type, "on") values (:'h_id', 'event_reminder', false);

select is(pg_temp.as_account(:'g_id', 'select events.scan_reminders()::text'),
  'permission denied for schema events', 'members cannot run the scan');
select is(pg_temp.scan(), '1', 'the scan finds one event due: going members, within the lead time');
select is(
  (select row(m.due_at = e.starts_at - interval '60 minutes', m.sent_at = now())::text
   from events.reminders m join events.events e using (event_id)
   where m.event_id = pg_temp.ev('Soon')),
  row(true, true)::text, 'the reminder is recorded as due at the lead time and sent');
select is(
  (select string_agg(d.payload ->> 'event_id', ',') from kernel.domain_events d
   where d.event_type = 'event.reminder_due'),
  pg_temp.ev('Soon')::text, 'one event.reminder_due, for that event only');
select is(
  (select string_agg(k, ',' order by k) from kernel.domain_events d, jsonb_object_keys(d.payload) k
   where d.event_type = 'event.reminder_due'),
  'event_id,organizer_actor_id,post_id', 'the reminder carries ids only');
select is(pg_temp.scan(), '0', 'scanning again sends nothing new');
select is(pg_temp.emitted('event.reminder_due', pg_temp.ev('Soon')), 1, 'still one reminder');
select pg_temp.deliver();
select is(pg_temp.told('event_reminder', pg_temp.ev('Soon')), 'g',
  'going members get the reminder, unless they turned reminders off');
select is((select count(*)::integer from kernel.job_runs where job = 'events_scan_reminders'), 1,
  'a scan that sent reminders is logged');
select pg_temp.go(:'n_id', pg_temp.ev('Soon'));
select is(pg_temp.scan() || pg_temp.emitted('event.reminder_due', pg_temp.ev('Soon')), '01',
  'someone going after the reminder went out gets none');

update kernel.config set value = '120' where key = 'events.reminder_lead_minutes';
select is(pg_temp.scan(), '1', 'with a longer lead time, the later event is due');
select pg_temp.deliver();
select is(pg_temp.told('event_reminder', pg_temp.ev('Later')), 'g,n',
  'its going members are reminded');

select is(pg_temp.upd(:'o_id', pg_temp.ev('Soon'), jsonb_build_object('starts_at',
    to_char(now() + interval '100 minutes', 'YYYY-MM-DD"T"HH24:MI:SSOF'))),
  '(published,)', 'moving an event');
select is(pg_temp.scan(), '1', 'gives the new time its own reminder');
select is((select count(*)::integer from events.reminders where event_id = pg_temp.ev('Soon')), 1,
  'one reminder row per event');

select pg_temp.mk(:'o_id', pg_temp.soon('Doomed', 30));
select pg_temp.go(:'g_id', pg_temp.ev('Doomed'));
select is(pg_temp.scan(), '1', 'a reminder is due');
select pg_temp.cancel(:'o_id', pg_temp.ev('Doomed')) = 'ok';
select pg_temp.deliver();
select is(pg_temp.told('event_reminder', pg_temp.ev('Doomed')) || '/'
    || pg_temp.told('event_cancelled', pg_temp.ev('Doomed')), '/g',
  'an event cancelled between the scan and delivery sends the cancel, not the reminder');

select * from finish();
rollback;

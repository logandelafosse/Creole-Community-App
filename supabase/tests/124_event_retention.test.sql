-- Retention for events and notifications (0089): ops.prune_tick() keeps delivered events for
-- 90 days and leaves waiting and parked ones alone; notifications.prune_tick() keeps the
-- inbox for 90 days.
begin;
select plan(16);

create function pg_temp.can_run(role text, sql text) returns boolean
language plpgsql as $$
begin
  if role = 'service' then perform tests.set_service();
  else perform tests.set_member(tests.make_account()); end if;
  execute sql;
  perform tests.reset_role();
  return true;
exception when insufficient_privilege then
  perform tests.reset_role();
  return false;
end $$;

-- An event `made` days ago, delivered or parked `done` days ago (null: still waiting).
create function pg_temp.event(kind text, made integer, delivered integer, parked integer default null)
returns bigint language sql as $$
  insert into kernel.domain_events (event_type, created_at, delivered_at, parked_at)
  values ('test.' || kind, now() - make_interval(days => made),
          now() - make_interval(days => delivered), now() - make_interval(days => parked))
  returning id
$$;
create function pg_temp.events_left() returns text[] language sql as $$
  select array(select substr(e.event_type, 6) from kernel.domain_events e
               where e.event_type like 'test.%' order by 1)
$$;

-- An inbox row made `made` days ago.
create function pg_temp.note(account uuid, made integer, seen boolean) returns uuid
language sql as $$
  insert into notifications.notifications (recipient_account_id, type, seen_at, created_at)
  values (note.account, 'reply', case when note.seen then now() end,
          now() - make_interval(days => note.made))
  returning notification_id
$$;

select is(
  array(select c.key || '=' || c.value from kernel.config c
        where c.key in ('kernel.events_keep_days', 'notifications.keep_days') order by 1),
  array['kernel.events_keep_days=90', 'notifications.keep_days=90'], 'both are kept 90 days');
select ok(not pg_temp.can_run('service', 'select kernel.prune_events()')
  and not pg_temp.can_run('service', 'select notifications.prune_tick()')
  and not pg_temp.can_run('service', 'select ops.prune_tick()'), 'no API role prunes');
select ok(not pg_temp.can_run('member', 'select kernel.prune_events()')
  and not pg_temp.can_run('member', 'select notifications.prune_tick()')
  and not pg_temp.can_run('member', 'select ops.prune_tick()'), 'a member cannot prune');

delete from kernel.domain_events;
delete from notifications.delivered_events;
delete from notifications.notifications;
select tests.make_member() as id \gset a_
delete from kernel.domain_events;

select pg_temp.event('old', 91, 91) as id \gset old_
select pg_temp.event('old_late', 200, 1) as id \gset late_
select pg_temp.event('recent', 89, 89) as id \gset recent_
select pg_temp.event('waiting', 200, null) as id \gset waiting_
select pg_temp.event('parked', 200, null, 199) as id \gset parked_
insert into notifications.delivered_events (event_id, delivered_at) values
  (:old_id, now() - interval '91 days'), (:recent_id, now() - interval '89 days'),
  (:parked_id, now() - interval '199 days');

select pg_temp.note(:'a_id', 91, true) as id \gset seen_
select pg_temp.note(:'a_id', 91, false) as id \gset unseen_
select pg_temp.note(:'a_id', 89, true) as id \gset kept_
insert into notifications.push_queue (notification_id) values (:'unseen_id'), (:'kept_id');

select ok(ops.prune_tick() is not null and notifications.prune_tick() is not null, 'both prunes run');
select is(pg_temp.events_left(), array['old_late', 'parked', 'recent', 'waiting'],
  'an event delivered over 90 days ago goes; a late, parked, recent or waiting one stays');
select is(
  array(select n.notification_id from notifications.notifications n),
  array[:'kept_id'::uuid], 'inbox rows over 90 days old go, seen or not; newer ones stay');
select is(
  array(select q.notification_id from notifications.push_queue q),
  array[:'kept_id'::uuid], 'and take their queued push with them');
select is(
  array(select d.event_id from notifications.delivered_events d order by 1),
  array[:recent_id, :parked_id]::bigint[],
  'a delivery mark goes with its event, and stays while the event does');
select is(
  array(select r.job || ':' || r.status || ':' || coalesce(r.stats ->> 'events_deleted',
          (r.stats ->> 'notifications_deleted') || ':' || (r.stats ->> 'delivery_marks_deleted'))
        from kernel.job_runs r where r.job in ('ops_prune', 'notifications_prune') order by r.job),
  array['notifications_prune:ok:2:1', 'ops_prune:ok:1'], 'each run records what it deleted');

-- A second run finds nothing more.
select kernel.prune_events() as n \gset again_
select notifications.prune_tick() as id \gset again_
select is(
  (select :again_n || ':' || (r.stats ->> 'notifications_deleted') || ':'
          || (r.stats ->> 'delivery_marks_deleted')
   from kernel.job_runs r where r.id = :again_id),
  '0:0:0', 'running them again deletes nothing');

-- An old parked event put back in the queue, as docs/runbook/outbox-lag.md says, notifies
-- nobody twice: its mark is still there. (Dated now, as its age alone would stop it: 0098.)
select tests.make_member() as id \gset b_
update kernel.domain_events set event_type = 'follow.created', parked_at = null, created_at = now(),
  payload = jsonb_build_object(
    'follower_actor_id', actors.actor_of(:'b_id'), 'followee_actor_id', actors.actor_of(:'a_id'),
    'recipient_actor_ids', jsonb_build_array(actors.actor_of(:'a_id')))
where id = :parked_id;
select is(notifications.deliver(:parked_id), 0, 'an event with its mark creates nothing');
delete from notifications.delivered_events where event_id = :parked_id;
select is(notifications.deliver(:parked_id), 1, 'which without the mark it would');

-- Settings under the floor are raised to it.
update kernel.config set value = '0'
where key in ('kernel.events_keep_days', 'notifications.keep_days');
delete from kernel.domain_events;
delete from notifications.notifications;
select pg_temp.event('six', 6, 6), pg_temp.event('eight', 8, 8);
select pg_temp.note(:'a_id', 6, true) as id \gset six_
select pg_temp.note(:'a_id', 8, true) as id \gset eight_
select ops.prune_tick(), notifications.prune_tick();
select is(pg_temp.events_left(), array['six'], 'a keep of 0 days still keeps 7 days of events');
select is(
  array(select n.notification_id from notifications.notifications n),
  array[:'six_id'::uuid], 'and 7 days of notifications');

-- The prunes find old rows by date.
select ok(
  (select count(*) from pg_indexes
   where indexname in ('domain_events_created', 'notifications_created', 'delivered_events_at')) = 3,
  'each table has an index on the date its prune compares');
select is(
  (select e.subject || ':' || e.cron_job || ':' || e.level || ':' || e.watched
   from ops.expectations e where e.key = 'job_notifications_prune'),
  'notifications_prune:kv-notifications-prune:ticket:true', 'the inbox prune has its health check');

select * from finish();
rollback;

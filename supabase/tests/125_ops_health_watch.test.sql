-- M6: what health-watch is told to send. A check is reported when it starts to fail,
-- again after its level's repeat time, and once when it passes; a warning changes
-- nothing. What was not marked as sent is due again. api.health_pulse() shows whether
-- health-watch itself still runs. All of it is for the server only.
begin;
select plan(29);

create function pg_temp.due() returns text[]
language plpgsql as $$
declare r text[];
begin
  perform tests.set_service();
  select coalesce(array_agg(a.check_key || ':' || a.change || ':' || a.level), '{}') into r
  from api.health_alerts() a;
  perform tests.reset_role();
  return r;
end $$;

-- Marks everything due as sent, as the function does.
create function pg_temp.send() returns integer
language plpgsql as $$
declare n integer;
begin
  perform tests.set_service();
  select api.mark_alerts(coalesce(jsonb_agg(to_jsonb(a)), '[]')) into n from api.health_alerts() a;
  perform tests.reset_role();
  return n;
end $$;

create function pg_temp.pulse() returns text
language plpgsql as $$
declare r text;
begin
  perform tests.set_service();
  r := api.health_pulse();
  perform tests.reset_role();
  return r;
end $$;

create function pg_temp.can_run(role text, sql text) returns boolean
language plpgsql as $$
begin
  if role = 'anon' then perform tests.set_anon();
  elsif role = 'service' then perform tests.set_service();
  else perform tests.set_member(tests.make_account()); end if;
  execute sql;
  perform tests.reset_role();
  return true;
exception when insufficient_privilege then
  perform tests.reset_role();
  return false;
end $$;

create function pg_temp.dispatcher(age interval) returns void
language sql as $$
  delete from kernel.job_runs where job = 'dispatch-events';
  insert into kernel.job_runs (job, started_at, finished_at, status)
  values ('dispatch-events', now() - dispatcher.age, now() - dispatcher.age, 'ok');
$$;

-- Who may call -----------------------------------------------------------------------------------

select ok(not pg_temp.can_run(r, f), r || ' cannot run ' || f)
from (values ('anon'), ('member')) a (r),
     (values ('select * from api.health_alerts()'), ('select api.mark_alerts(''[]'')'),
             ('select api.health_pulse()')) b (f);
select ok(pg_temp.can_run('service', f), 'the server can run ' || f)
from (values ('select * from api.health_alerts()'), ('select api.mark_alerts(''[]'')'),
             ('select api.health_pulse()')) b (f);
select ok(not pg_temp.can_run('anon', 'select * from ops.alerts'), 'a visitor cannot read ops.alerts');

-- A quiet, healthy database: nothing to send -------------------------------------------------------

delete from ops.alerts;
delete from kernel.job_runs;
select is(pg_temp.pulse(), 'off', 'the pulse is off where health-watch has never run');
update kernel.domain_events set delivered_at = now() where delivered_at is null;
insert into kernel.job_runs (job, started_at, finished_at, status)
select e.subject, now() - interval '30 seconds', now(), 'ok'
from ops.expectations e where e.kind = 'job' and e.watched;
update sources.sync_state set last_run_at = now(), last_ok_at = now(), last_error = null,
  events_error = null;
select is(pg_temp.due(), '{}'::text[], 'nothing is due while every check passes');
select is(pg_temp.pulse(), 'ok', 'the pulse is ok after a good run');

-- One failing period ----------------------------------------------------------------------------------

select pg_temp.dispatcher('6 minutes');
select is(pg_temp.due(), '{}'::text[], 'a warning sends nothing');
select pg_temp.dispatcher('11 minutes');
select is(pg_temp.due(), array['job_dispatch_events:opened:page'], 'a check that fails is due');
select is(pg_temp.due(), array['job_dispatch_events:opened:page'],
  'and stays due until it is marked as sent');
select is(pg_temp.send(), 1, 'marking it records one alert');
select is(pg_temp.due(), '{}'::text[], 'sent once, it is not sent every five minutes');

update ops.alerts set sent_at = now() - interval '3 hours';
select is(pg_temp.due(), '{}'::text[], 'a page still failing after 3 hours stays quiet');
update ops.alerts set opened_at = now() - interval '5 hours', sent_at = now() - interval '4 hours';
select is(pg_temp.due(), array['job_dispatch_events:still:page'], 'after 4 hours it is sent again');
select pg_temp.send();
select is((select a.opened_at from ops.alerts a), now() - interval '5 hours',
  'a repeat keeps the time the failure began');

select pg_temp.dispatcher('6 minutes');
select is(pg_temp.due(), '{}'::text[], 'back to a warning, the alert stays open and quiet');
select pg_temp.dispatcher('0 minutes');
select is(pg_temp.due(), array['job_dispatch_events:resolved:page'], 'passing again is told once');
select pg_temp.send();
select is(pg_temp.due() || (select count(*)::text from ops.alerts), array['0'],
  'and then the alert is gone');

-- Tickets, and a ticket that becomes a page -----------------------------------------------------------

delete from kernel.job_runs where job = 'dispatch-events';
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('dispatch-events', now() - interval '13 minutes', now() - interval '13 minutes', 'ok');
insert into kernel.job_runs (job, started_at, status)
values ('dispatch-events', now() - interval '12 minutes', 'running'),
       ('dispatch-events', now() - interval '30 seconds', 'running');
select is(pg_temp.due(), array['job_dispatch_events:opened:ticket'], 'a stuck run is a ticket');
select pg_temp.send();
update ops.alerts set sent_at = now() - interval '5 hours';
select is(pg_temp.due(), '{}'::text[], 'a ticket is not repeated after 5 hours');
select pg_temp.dispatcher('11 minutes');
select is(pg_temp.due(), array['job_dispatch_events:opened:page'],
  'a ticket that becomes a page is sent at once');

-- A check no longer watched closes its alert.
select pg_temp.send();
update ops.expectations set watched = false where key = 'job_dispatch_events';
select is(pg_temp.due(), array['job_dispatch_events:resolved:page'],
  'a check no longer watched closes its alert');

-- The pulse ----------------------------------------------------------------------------------------------

update kernel.job_runs set started_at = now() - interval '31 minutes' where job = 'health-watch';
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('health-watch', now(), now(), 'failed');
select is(pg_temp.pulse(), 'late', 'failed runs only for half an hour: the pulse is late');

select * from finish();
rollback;

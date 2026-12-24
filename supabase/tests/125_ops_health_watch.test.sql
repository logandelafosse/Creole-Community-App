-- M6: what health-watch is told to send. A check is due when it starts to fail, again
-- after its level's repeat time, and once when it passes; a warning changes nothing. Each
-- channel stays due until it is marked. api.health_pulse() shows whether health-watch
-- itself still works. All of it is for the server only.
begin;
select plan(45);

-- check:level:what is due (P phone, M mail), or check:level:fine:...; quiet rows left out.
create function pg_temp.due() returns text[]
language plpgsql as $$
declare r text[];
begin
  perform tests.set_service();
  select coalesce(array_agg(a.check_key || ':' || a.level || case when a.resolved then ':fine' else '' end
    || ':' || case when a.phone_due then 'P' else '' end || case when a.mail_due then 'M' else '' end), '{}')
  into r from api.health_alerts() a
  where a.phone_due or a.mail_due or a.resolved;
  perform tests.reset_role();
  return r;
end $$;

-- What the function does after a run where these channels took everything due.
create function pg_temp.send(phone boolean, mail boolean) returns integer
language plpgsql as $$
declare n integer;
begin
  perform tests.set_service();
  select api.mark_alerts(coalesce(jsonb_agg(jsonb_build_object('check_key', a.check_key,
    'resolved', a.resolved, 'phone', send.phone and a.phone_due, 'mail', send.mail and a.mail_due)), '[]'))
  into n from api.health_alerts() a;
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
select is(pg_temp.due(), array['job_dispatch_events:page:PM'], 'a check that fails is due');
create temp table began as select a.opened_at from ops.alerts a;
update ops.alerts set opened_at = opened_at - interval '5 minutes';
select is(pg_temp.due(), array['job_dispatch_events:page:PM'],
  'and stays due until it is marked as sent');
select is((select a.opened_at from ops.alerts a),
  (select b.opened_at - interval '5 minutes' from began b),
  'one failing period keeps its start, sent or not, so mail groups it');
select is(pg_temp.send(false, true), 1, 'mail takes it, the phone refuses');
select is(pg_temp.due(), array['job_dispatch_events:page:P'], 'only the phone is still due');
select pg_temp.send(true, true);
select is(pg_temp.due(), '{}'::text[], 'sent once, it is not sent every five minutes');

update ops.alerts set phone_at = now() - interval '3 hours', mail_at = now() - interval '3 hours';
select is(pg_temp.due(), '{}'::text[], 'a page still failing after 3 hours stays quiet');
update ops.alerts set phone_at = now() - interval '4 hours', mail_at = now() - interval '4 hours';
select is(pg_temp.due(), array['job_dispatch_events:page:PM'], 'after 4 hours it is sent again');
select pg_temp.send(true, true);

select pg_temp.dispatcher('6 minutes');
select is(pg_temp.due(), '{}'::text[], 'back to a warning, the alert stays open and quiet');
select is((select count(*) from ops.alerts), 1::bigint, 'and is not closed');
select pg_temp.dispatcher('0 minutes');
select is(pg_temp.due(), array['job_dispatch_events:page:fine:P'],
  'passing again is told once, to the phone');
select pg_temp.send(true, false);
select is((select count(*) from ops.alerts), 0::bigint, 'and then the alert is gone');

-- Tickets, and a ticket that becomes a page -----------------------------------------------------------

delete from kernel.job_runs where job = 'dispatch-events';
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('dispatch-events', now() - interval '13 minutes', now() - interval '13 minutes', 'ok');
insert into kernel.job_runs (job, started_at, status)
values ('dispatch-events', now() - interval '12 minutes', 'running'),
       ('dispatch-events', now() - interval '30 seconds', 'running');
select is(pg_temp.due(), array['job_dispatch_events:ticket:PM'], 'a stuck run is a ticket');
select pg_temp.send(false, true);
update ops.alerts set mail_at = now() - interval '5 hours';
select is(pg_temp.due(), array['job_dispatch_events:ticket:P'], 'a ticket is not mailed again after 5 hours');
create temp table stuck as select job, started_at, finished_at, status from kernel.job_runs where job = 'dispatch-events';
select pg_temp.dispatcher('11 minutes');
select is(pg_temp.due(), array['job_dispatch_events:page:PM'],
  'a ticket that becomes a page is due at once, on both channels');
select pg_temp.send(true, true);
delete from kernel.job_runs where job = 'dispatch-events';
insert into kernel.job_runs (job, started_at, finished_at, status) select * from stuck;
select is(pg_temp.due(), '{}'::text[], 'back to a ticket, it is not due again');
select is((select a.level from ops.alerts a), 'page',
  'and stays a page until it passes, so moving between the two does not page each time');

-- A period ends when the check passes -----------------------------------------------------------------

select pg_temp.dispatcher('0 minutes');
select is(pg_temp.due(), array['job_dispatch_events:page:fine:P'], 'it passes; the phone refuses to hear it');
update ops.alerts set opened_at = now() - interval '1 hour';
select pg_temp.dispatcher('11 minutes');
select is(pg_temp.due(), array['job_dispatch_events:page:PM'],
  'failing again is due on both channels, although the last one was mailed minutes ago');
select is((select a.opened_at from ops.alerts a), now(), 'and is a new period, so a new mail');
select pg_temp.send(false, true);
select pg_temp.dispatcher('0 minutes');
select is(pg_temp.due(), '{}'::text[],
  'the phone is not told a check is fine when it never heard of the failure');
select is((select count(*) from ops.alerts), 0::bigint, 'and the alert is closed');

-- The phone heard the ticket, refused the page: it still hears of the recovery.
delete from kernel.job_runs where job = 'dispatch-events';
insert into kernel.job_runs (job, started_at, finished_at, status) select * from stuck;
select is(pg_temp.due(), array['job_dispatch_events:ticket:PM'], 'a new period takes the level of its own failure');
select pg_temp.send(true, true);
select pg_temp.dispatcher('11 minutes');
select is(pg_temp.due(), array['job_dispatch_events:page:PM'], 'the ticket becomes a page');
select pg_temp.dispatcher('0 minutes');
select is(pg_temp.due(), array['job_dispatch_events:page:fine:P'],
  'the phone hears of the recovery, having heard only of the ticket');
select pg_temp.send(true, false);

-- Down to a warning for longer than a day, never passing: failing again is new.
select pg_temp.dispatcher('11 minutes');
select pg_temp.due();
select pg_temp.send(true, true);
update ops.alerts set failed_at = now() - interval '23 hours', opened_at = now() - interval '30 days';
select is(pg_temp.due(), '{}'::text[], 'failing again within a day is the same period');
update ops.alerts set failed_at = now() - interval '25 hours', opened_at = now() - interval '30 days';
select is(pg_temp.due(), array['job_dispatch_events:page:PM'], 'after more than a day it is a new one');

update ops.expectations set watched = false where key = 'job_dispatch_events';
select is(pg_temp.due(), '{}'::text[], 'a check no longer watched is not reported');
select is((select count(*) from ops.alerts), 0::bigint, 'and its alert is closed');

-- The pulse ----------------------------------------------------------------------------------------------

update kernel.job_runs set started_at = now() - interval '31 minutes' where job = 'health-watch';
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('health-watch', now(), now(), 'failed');
select is(pg_temp.pulse(), 'late', 'failed runs only for half an hour: the pulse is late');
delete from kernel.job_runs where job = 'health-watch' and status = 'ok';
select is(pg_temp.pulse(), 'ok', 'a first run minutes ago, even failed, is not late yet');

select * from finish();
rollback;

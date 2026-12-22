-- Monitoring retention (0070): ops.prune_tick() keeps kernel.job_runs for 90 days and
-- ops.sli_daily for 13 months, records its own run, and never goes below its floors.
begin;
select plan(12);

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

create function pg_temp.today() returns date
language sql as $$ select (now() at time zone 'America/Chicago')::date $$;

select is(
  (select e.subject || ':' || e.cron_job || ':' || e.level || ':' || e.watched
   from ops.expectations e where e.key = 'job_ops_prune'),
  'ops_prune:kv-ops-prune:ticket:true', 'the prune job has its expectation row');
select is(
  array(select c.key || '=' || c.value from kernel.config c
        where c.key in ('ops.job_runs_keep_days', 'ops.sli_daily_keep_months') order by 1),
  array['ops.job_runs_keep_days=90', 'ops.sli_daily_keep_months=13'],
  'run records are kept 90 days and daily figures 13 months');
select ok(not pg_temp.can_run('service', 'select ops.prune_tick()'), 'no API role prunes');
select ok(not pg_temp.can_run('member', 'select ops.prune_tick()'), 'a member cannot prune');

delete from kernel.job_runs;
delete from ops.sli_daily;
insert into kernel.job_runs (job, started_at, finished_at, status) values
  ('dispatch-events', now() - interval '91 days', now() - interval '91 days', 'ok'),
  ('dispatch-events', now() - interval '89 days', now() - interval '89 days', 'ok'),
  ('send-push', now() - interval '120 days', null, 'running'),
  ('send-push', now() - interval '1 minute', now(), 'ok');
insert into ops.sli_daily (day, sli, good, total) values
  ((pg_temp.today() - interval '13 months' - interval '1 day')::date, 'outbox_fresh', 1, 1),
  ((pg_temp.today() - interval '13 months')::date, 'outbox_fresh', 1, 1),
  (pg_temp.today() - 1, 'outbox_fresh', 1, 1);

select ok(ops.prune_tick() is not null, 'the prune runs');
select is(
  array(select r.job || ':' || round(extract(epoch from now() - r.started_at) / 86400)
        from kernel.job_runs r where r.job <> 'ops_prune' order by r.started_at),
  array['dispatch-events:89', 'send-push:0'],
  'run records older than 90 days go, a stuck one too; newer ones stay');
select is(
  array(select d.day from ops.sli_daily d order by d.day),
  array[(pg_temp.today() - interval '13 months')::date, pg_temp.today() - 1],
  'daily figures older than 13 months go; the day 13 months back stays');
select is(
  (select r.status || ':' || (r.stats ->> 'job_runs_deleted') || ':'
          || (r.stats ->> 'sli_daily_deleted')
   from kernel.job_runs r where r.job = 'ops_prune'),
  'ok:2:1', 'it records its run with what it deleted');

-- Running it again deletes nothing and keeps its own earlier run.
select ok(ops.prune_tick() is not null, 'it can run again');
select is((select count(*) from kernel.job_runs r where r.job = 'ops_prune'), 2::bigint,
  'both prune runs are kept');

-- A setting under the floor is raised to it.
update kernel.config set value = '0' where key = 'ops.job_runs_keep_days';
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('media-cleanup', now() - interval '6 days', now() - interval '6 days', 'ok');
select ops.prune_tick();
select is((select count(*) from kernel.job_runs r where r.job = 'media-cleanup'), 1::bigint,
  'a keep of 0 days still keeps 7');
select is(
  (select (r.stats ->> 'job_runs_keep_days') from kernel.job_runs r where r.job = 'ops_prune'
   order by r.id desc limit 1),
  '7', 'the run records the length it used');

select * from finish();
rollback;

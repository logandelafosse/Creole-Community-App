-- 0070 ops: retention for monitoring data (monitoring plan v2, question 11, as Logan
-- decided on 2026-12-22: run records 90 days, daily SLO figures 13 months).
--
-- ops.prune_tick() runs each day (cron kv-ops-prune) and deletes:
--   kernel.job_runs  rows started more than ops.job_runs_keep_days ago (90)
--   ops.sli_daily    days more than ops.sli_daily_keep_months before today (13), in
--                    identity.day_time_zone, so a 28-day window is never cut short
-- It records its own run as ops_prune (counts of rows deleted), after the delete, so its
-- newest row always survives; job_ops_prune watches it like the other daily jobs.
-- Rows still `running` are deleted too once that old: a stuck run that old has long been
-- reported. Both lengths are kernel.config keys; a value under the floor (7 days, 2
-- months) is raised to it, so a typo can't empty the tables the health checks read.
-- Number 0070 leaves 0068 and 0069 to the guardrails PR, which is merging alongside.

insert into kernel.config (key, value) values
  ('ops.job_runs_keep_days', '90'),
  ('ops.sli_daily_keep_months', '13')
on conflict (key) do nothing;

create index job_runs_started on kernel.job_runs (started_at);

insert into ops.expectations
  (key, kind, subject, cron_job, watched, warn_after, fail_after, fail_count, level, owner, runbook)
values
  ('job_ops_prune', 'job', 'ops_prune', 'kv-ops-prune', true,
   '25 hours', '28 hours', 1, 'ticket', 'logan', 'docs/runbook/job-failure.md');

create function ops.prune_tick()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  keep_days integer := greatest(7, kernel.config_int('ops.job_runs_keep_days', 90));
  keep_months integer := greatest(2, kernel.config_int('ops.sli_daily_keep_months', 13));
  today date := (now() at time zone
    identity.config_text('identity.day_time_zone', 'America/Chicago'))::date;
  runs bigint;
  days bigint;
  run_id bigint;
begin
  delete from kernel.job_runs r where r.started_at < now() - make_interval(days => keep_days);
  get diagnostics runs = row_count;
  delete from ops.sli_daily d where d.day < (today - make_interval(months => keep_months))::date;
  get diagnostics days = row_count;
  run_id := kernel.start_job('ops_prune');
  perform kernel.finish_job(run_id, 'ok', jsonb_build_object(
    'job_runs_deleted', runs, 'sli_daily_deleted', days,
    'job_runs_keep_days', keep_days, 'sli_daily_keep_months', keep_months));
  return run_id;
end
$$;

-- Run by cron (as the owner) or by hand from the SQL editor.
revoke execute on function ops.prune_tick() from public, anon, authenticated, service_role;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-ops-prune', '40 7 * * *', 'select ops.prune_tick()');
  end if;
end
$$;

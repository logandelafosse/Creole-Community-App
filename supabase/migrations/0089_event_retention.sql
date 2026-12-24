-- 0089 retention for events and notifications (storage plan, step 2; Logan agreed on
-- 2026-12-24): 90 days for both. Each message leaves about 830 bytes in these tables,
-- more than twice its own size, and nothing removed them.
--
-- kernel.prune_events(), called by ops.prune_tick (0070, cron kv-ops-prune), deletes rows of
-- kernel.domain_events both made and delivered more than kernel.events_keep_days ago.
-- Waiting and parked events stay however old they are: a person decides about those
-- (docs/runbook/outbox-lag.md).
--
-- notifications.prune_tick() (cron kv-notifications-prune, ten minutes later; no module
-- calls notifications, so it has its own job) deletes inbox rows, seen or not, more than
-- notifications.keep_days old, and the delivered_events marks whose event is gone. A mark
-- outlives its event, so putting an old parked event back in the queue never notifies twice.
--
-- Both lengths are kernel.config keys; a value under 7 days is raised to 7, so a typo
-- can't empty the inbox or the days ops.sli_daily_tick still counts (the last three).

insert into kernel.config (key, value) values
  ('kernel.events_keep_days', '90'),
  ('notifications.keep_days', '90')
on conflict (key) do nothing;

-- kernel.domain_events has its created_at index since 0067.
create index notifications_created on notifications.notifications (created_at);
create index delivered_events_at on notifications.delivered_events (delivered_at);

insert into ops.expectations
  (key, kind, subject, cron_job, watched, warn_after, fail_after, fail_count, level, owner, runbook)
values
  ('job_notifications_prune', 'job', 'notifications_prune', 'kv-notifications-prune', true,
   '25 hours', '28 hours', 1, 'ticket', 'logan', 'docs/runbook/job-failure.md');

create function kernel.prune_events()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  cutoff timestamptz := now() - make_interval(
    days => greatest(7, kernel.config_int('kernel.events_keep_days', 90)));
  removed bigint;
begin
  delete from kernel.domain_events e
  where e.created_at < cutoff and e.delivered_at < cutoff;
  get diagnostics removed = row_count;
  return removed;
end
$$;

create function notifications.prune_tick()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  keep_days integer := greatest(7, kernel.config_int('notifications.keep_days', 90));
  cutoff timestamptz := now() - make_interval(days => keep_days);
  rows_gone bigint;
  marks_gone bigint;
  run_id bigint;
begin
  -- A push still queued for a row goes with it (push_queue cascades).
  delete from notifications.notifications n where n.created_at < cutoff;
  get diagnostics rows_gone = row_count;
  delete from notifications.delivered_events d
  where d.delivered_at < cutoff
    and not exists (select from kernel.domain_events e where e.id = d.event_id);
  get diagnostics marks_gone = row_count;
  run_id := kernel.start_job('notifications_prune');
  perform kernel.finish_job(run_id, 'ok', jsonb_build_object(
    'notifications_deleted', rows_gone, 'delivery_marks_deleted', marks_gone,
    'keep_days', keep_days));
  return run_id;
end
$$;

-- As 0070 left it, with delivered events.
create or replace function ops.prune_tick()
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
  events bigint;
  run_id bigint;
begin
  delete from kernel.job_runs r where r.started_at < now() - make_interval(days => keep_days);
  get diagnostics runs = row_count;
  delete from ops.sli_daily d where d.day < (today - make_interval(months => keep_months))::date;
  get diagnostics days = row_count;
  events := kernel.prune_events();
  run_id := kernel.start_job('ops_prune');
  perform kernel.finish_job(run_id, 'ok', jsonb_build_object(
    'job_runs_deleted', runs, 'sli_daily_deleted', days,
    'events_deleted', events,
    'job_runs_keep_days', keep_days, 'sli_daily_keep_months', keep_months));
  return run_id;
end
$$;

-- Run by cron (as the owner) or by hand from the SQL editor.
revoke execute on function kernel.prune_events(), notifications.prune_tick(), ops.prune_tick()
  from public, anon, authenticated, service_role;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule(
      'kv-notifications-prune', '50 7 * * *', 'select notifications.prune_tick()');
  end if;
end
$$;

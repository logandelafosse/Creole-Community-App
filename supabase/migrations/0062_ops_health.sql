-- 0062 ops: health checks and the weekly report (K106; monitoring plan v2, M14 + M4,
-- sections 3.0, 3.6, 3.7, 3.11 to 3.13).
--
-- * ops.expectations declares each check: its kind, what it watches, its warn and fail
--   thresholds, its alert level, its owner and its runbook page (docs/runbook/). Every
--   pg_cron job has a row (pgTAP 100 and tools/__tests__/runbook.test.js check it), so a
--   new job, queue or sync adds its row in the same PR.
-- * api.health_checks() (service role only) returns one row per expectation: pass, warn,
--   fail or skip, with a number, a code and the level of the part that graded it. Ids and
--   counts only, never text. A check grades each of its parts and reports the worst:
--     outbox  how long the oldest claimable row (next_attempt_at passed, not parked) has
--             waited (the row's level); rows waiting out a retry backoff, by age (ticket)
--     job     kernel.job_runs: time since the newest run (a job that never ran warns
--             until fail_after has passed since its row was made, then fails), consecutive
--             failed runs (both the row's level), and runs left 'running' past
--             ops.stuck_run_minutes with no finished run after them (ticket; plan 3.6)
--     sync    sources.sync_state: a feed or import whose last run failed, or whose last
--             good run is older than the thresholds (rss sources); thresholds default to
--             3 and 6 times sources.sync_interval_minutes (plan 3.12)
--     purge   accounts still not purged after purge_at (the delete-account job and
--             api.purge_account)
--     queue   open moderation cases older than the thresholds
--   skip: a cron job whose kernel.job_runs rows cannot show it failing yet (send-push and
--   the screening sweep record none, monitoring plan M3; event reminders, see its row),
--   declared so the gap stays visible.
-- * Delivery (the health-watch function, email or ntfy) is a later PR; see
--   docs/runbook/README.md. Thresholds below are the plan's starting values.
-- * ops.weekly_report(week_of) counts the four weekly measures from ids, states, tags and
--   timestamps. It is a SQL-standard body, so Postgres records the columns it reads;
--   pgTAP 100 checks that none is post, comment or message text.

create schema if not exists ops;
revoke all on schema ops from public, anon, authenticated;
grant usage on schema ops to service_role;

insert into kernel.config (key, value) values
  ('ops.stuck_run_minutes', '10')
on conflict (key) do nothing;

create table ops.expectations (
  key text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
  kind text not null check (kind in ('outbox', 'job', 'sync', 'purge', 'queue')),
  -- What is watched: the job name in kernel.job_runs, or the table.
  subject text not null check (length(subject) between 1 and 100),
  -- The pg_cron job this row stands for, if any.
  cron_job text unique check (cron_job ~ '^kv-[a-z0-9-]+$'),
  -- False for a job whose runs cannot show it failing yet: reported as skip.
  watched boolean not null default true,
  -- Age thresholds; null turns the age check off for a job, and for sync means 3 and 6
  -- times sources.sync_interval_minutes.
  warn_after interval,
  fail_after interval,
  -- Consecutive failed runs that fail a job check (fewer warn).
  fail_count integer not null default 1 check (fail_count between 1 and 100),
  -- page: a fail reaches the phone; ticket: a warn or fail goes to the daily mail.
  level text not null check (level in ('page', 'ticket')),
  owner text not null check (length(btrim(owner)) > 0),
  runbook text not null check (runbook ~ '^docs/runbook/[a-z0-9-]+\.md$'),
  -- A job that has never run warns until fail_after has passed since then, then fails.
  created_at timestamptz not null default now(),
  check (warn_after is null or fail_after is null or warn_after <= fail_after),
  check (kind in ('job', 'sync') or (warn_after is not null and fail_after is not null))
);
alter table ops.expectations enable row level security;
revoke all on ops.expectations from public, anon, authenticated;
grant select on ops.expectations to service_role;

insert into ops.expectations
  (key, kind, subject, cron_job, watched, warn_after, fail_after, fail_count, level, owner, runbook)
values
  ('outbox_lag', 'outbox', 'kernel.domain_events', null, true,
   '5 minutes', '10 minutes', 1, 'page', 'logan', 'docs/runbook/outbox-lag.md'),
  ('job_dispatch_events', 'job', 'dispatch-events', 'kv-dispatch-events', true,
   '5 minutes', '10 minutes', 3, 'page', 'logan', 'docs/runbook/job-failure.md'),
  ('job_send_push', 'job', 'send-push', 'kv-send-push', false,
   null, null, 3, 'ticket', 'logan', 'docs/runbook/job-failure.md'),
  ('job_screening_sweep', 'job', 'screening-sweep', 'kv-screening-sweep', false,
   null, null, 1, 'ticket', 'logan', 'docs/runbook/job-failure.md'),
  ('job_identity_cleanup_pending', 'job', 'identity_cleanup_pending',
   'kv-identity-cleanup-pending', true,
   '25 hours', '28 hours', 1, 'ticket', 'logan', 'docs/runbook/job-failure.md'),
  ('job_media_cleanup', 'job', 'media-cleanup', 'kv-media-cleanup', true,
   '25 hours', '28 hours', 1, 'ticket', 'logan', 'docs/runbook/job-failure.md'),
  ('job_moderation_prune_rate_counters', 'job', 'moderation_prune_rate_counters',
   'kv-moderation-prune-rate-counters', true,
   '25 hours', '28 hours', 1, 'ticket', 'logan', 'docs/runbook/job-failure.md'),
  -- Not checked: scan_reminders writes a job_runs row only when it reminds someone,
  -- always 'ok', and when it raises, its transaction rolls back and leaves no row. No row
  -- can show it failing, and a quiet day without events looks the same as a dead job.
  ('job_events_reminders', 'job', 'events_scan_reminders', 'kv-events-reminders', false,
   null, null, 1, 'ticket', 'logan', 'docs/runbook/job-failure.md'),
  ('job_moderation_end_suspensions', 'job', 'moderation_end_suspensions',
   'kv-moderation-end-suspensions', true,
   '15 minutes', '30 minutes', 1, 'ticket', 'logan', 'docs/runbook/job-failure.md'),
  ('job_moderation_expire_evidence', 'job', 'moderation_expire_evidence',
   'kv-moderation-expire-evidence', true,
   '25 hours', '28 hours', 1, 'ticket', 'logan', 'docs/runbook/job-failure.md'),
  ('job_delete_account', 'job', 'delete-account', 'kv-delete-account', true,
   '25 hours', '28 hours', 1, 'ticket', 'logan', 'docs/runbook/purge-failure.md'),
  -- Thresholds: 3 and 6 times sources.sync_interval_minutes, read at check time.
  ('sync_sources', 'sync', 'sources.sync_state', 'kv-sources-sync', true,
   null, null, 1, 'ticket', 'logan', 'docs/runbook/sync-failure.md'),
  -- The purge runs daily, so an account may wait up to a day past purge_at.
  ('purge_overdue', 'purge', 'identity.accounts', null, true,
   '26 hours', '48 hours', 1, 'ticket', 'logan', 'docs/runbook/purge-failure.md'),
  ('moderation_cases', 'queue', 'moderation.cases', null, true,
   '12 hours', '24 hours', 1, 'ticket', 'logan', 'docs/runbook/moderation-queue.md');

-- One check -----------------------------------------------------------------------------------

-- pass, warn or fail for an age against a row's thresholds.
create function ops.grade(age interval, warn_after interval, fail_after interval)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when grade.age is null then 'pass'
    when grade.fail_after is not null and grade.age > grade.fail_after then 'fail'
    when grade.warn_after is not null and grade.age > grade.warn_after then 'warn'
    else 'pass' end
$$;

create function ops.worst(a text, b text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when 'fail' in (worst.a, worst.b) then 'fail'
    when 'warn' in (worst.a, worst.b) then 'warn'
    else coalesce(worst.a, worst.b) end
$$;

-- One graded part of a check: its status, the level it alerts at, observed (seconds for an
-- age, else a count), items (how many items it counts) and a code.
create type ops.part as (status text, level text, observed bigint, items bigint, detail text);

-- The worst part; on a tie, the first one given (callers list page-level parts first).
create function ops.worst_part(parts ops.part[])
returns ops.part
language plpgsql
immutable
set search_path = ''
as $$
declare
  st text;
  p ops.part;
begin
  foreach p in array parts loop
    st := ops.worst(st, p.status);
  end loop;
  foreach p in array parts loop
    if p.status = st then
      return p;
    end if;
  end loop;
  return null;
end
$$;

create function ops.run_check(e ops.expectations)
returns table (status text, level text, observed bigint, items bigint, detail text)
language plpgsql
stable
set search_path = ''
as $$
declare
  age interval;
  age2 interval;
  n bigint;
  n2 bigint;
  last_at timestamptz;
  last_done timestamptz;
  failures bigint;
  stuck bigint;
  warn_after interval := e.warn_after;
  fail_after interval := e.fail_after;
  p ops.part;
  ga ops.part;
begin
  if not e.watched then
    return query select 'skip', e.level, null::bigint, null::bigint, 'not_recorded';
    return;
  end if;

  if e.kind = 'outbox' then
    -- Claimable rows: how long each has waited since it could be claimed (its first
    -- attempt, or the end of its backoff). Rows in a retry backoff: age since emitted.
    select now() - min(greatest(d.created_at, d.next_attempt_at))
             filter (where d.next_attempt_at <= now()),
           count(*) filter (where d.next_attempt_at <= now()),
           now() - min(d.created_at) filter (where d.next_attempt_at > now()),
           count(*) filter (where d.next_attempt_at > now())
    into age, n, age2, n2
    from kernel.domain_events d
    where d.delivered_at is null and d.parked_at is null;
    p := ops.worst_part(array[
      (ops.grade(age, warn_after, fail_after), e.level,
       coalesce(extract(epoch from age), 0)::bigint, n, 'lag_seconds')::ops.part,
      (ops.grade(age2, warn_after, fail_after), 'ticket',
       coalesce(extract(epoch from age2), 0)::bigint, n2, 'retry_lag_seconds')::ops.part]);

  elsif e.kind = 'job' then
    select max(r.started_at), max(r.started_at) filter (where r.status <> 'running')
    into last_at, last_done
    from kernel.job_runs r where r.job = e.subject;
    -- Failed runs since the newest finished run that did not fail.
    select count(*) into failures
    from kernel.job_runs r
    where r.job = e.subject and r.status = 'failed'
      and r.started_at > coalesce((select max(o.started_at) from kernel.job_runs o
                                   where o.job = e.subject and o.status = 'ok'), '-infinity');
    -- Runs left running, with no finished run after them (a later run clears them).
    select count(*) into stuck
    from kernel.job_runs r
    where r.job = e.subject and r.status = 'running'
      and r.started_at > coalesce(last_done, '-infinity')
      and r.started_at < now() - make_interval(
        mins => kernel.config_int('ops.stuck_run_minutes', 10));
    if last_at is null and fail_after is null then
      ga := ('pass', e.level, null, 0, 'no_runs')::ops.part;
    elsif last_at is null then
      age := now() - e.created_at;
      ga := (case when age > fail_after then 'fail' else 'warn' end, e.level,
             extract(epoch from age)::bigint, 0, 'never_ran')::ops.part;
    else
      age := now() - last_at;
      ga := (ops.grade(age, warn_after, fail_after), e.level,
             extract(epoch from age)::bigint, 0, 'since_last_run')::ops.part;
    end if;
    p := ops.worst_part(array[
      ga,
      (case when failures = 0 then 'pass' when failures >= e.fail_count then 'fail'
            else 'warn' end, e.level, failures, failures, 'failed_runs')::ops.part,
      (case when stuck > 0 then 'fail' else 'pass' end, 'ticket', stuck, stuck,
       'stuck_run')::ops.part]);

  elsif e.kind = 'sync' then
    if warn_after is null or fail_after is null then
      age := make_interval(mins => greatest(1, kernel.config_int('sources.sync_interval_minutes', 30)));
      warn_after := coalesce(warn_after, 3 * age);
      fail_after := coalesce(fail_after, 6 * age);
    end if;
    -- A source fails when its last run failed and it has had no good run within
    -- fail_after, or (rss) its last good run is older than fail_after. A failed events
    -- feed, a failure after a recent good run, or an rss feed never synced or past
    -- warn_after warns.
    select coalesce(max(g.grade), 0), count(*) filter (where g.grade > 0)
    into failures, n
    from sources.sources s
    join sources.sync_state ss on ss.source_key = s.source_key
    cross join lateral (select case
      when ss.last_error is not null
           and (ss.last_ok_at is null or ss.last_ok_at < now() - fail_after) then 2
      when s.kind = 'rss' and ss.last_ok_at < now() - fail_after then 2
      when ss.last_error is not null or ss.events_error is not null then 1
      when s.kind = 'rss' and (ss.last_ok_at is null or ss.last_ok_at < now() - warn_after)
        then 1
      else 0 end) g (grade);
    p := (case failures when 2 then 'fail' when 1 then 'warn' else 'pass' end, e.level,
          n, n, 'failing_sources')::ops.part;

  elsif e.kind = 'purge' then
    -- The same accounts api.due_purges() hands the purge job (never the last admin).
    select now() - min(a.purge_at),
           count(*) filter (where a.purge_at < now() - warn_after)
    into age, n
    from identity.accounts a
    where a.access_state in ('deletion_pending', 'age_ineligible')
      and a.purge_at is not null and a.purge_at <= now()
      and not identity.is_last_admin(a.account_id);
    p := (ops.grade(age, warn_after, fail_after), e.level,
          coalesce(extract(epoch from age), 0)::bigint, n, 'overdue_seconds')::ops.part;

  elsif e.kind = 'queue' then
    select now() - min(c.opened_at),
           count(*) filter (where c.opened_at < now() - warn_after)
    into age, n
    from moderation.cases c
    where c.state = 'open';
    p := (ops.grade(age, warn_after, fail_after), e.level,
          coalesce(extract(epoch from age), 0)::bigint, n, 'oldest_open_seconds')::ops.part;
  end if;

  return query select p.status, p.level, p.observed, p.items, p.detail;
end
$$;

-- Every check, worst first.
create function ops.health_checks()
returns table (
  check_key text, kind text, status text, observed bigint, items bigint, detail text,
  level text, owner text, runbook text
)
language sql
stable
set search_path = ''
as $$
  select e.key, e.kind, r.status, r.observed, r.items, r.detail, r.level, e.owner, e.runbook
  from ops.expectations e
  cross join lateral ops.run_check(e) r
  order by case r.status when 'fail' then 0 when 'warn' then 1 when 'skip' then 2 else 3 end,
           case r.level when 'page' then 0 else 1 end,
           e.key
$$;

-- pg_cron jobs with no expectation row (empty without pg_cron).
create function ops.unwatched_cron_jobs()
returns setof text
language plpgsql
stable
set search_path = ''
as $$
begin
  if to_regclass('cron.job') is null then
    return;
  end if;
  return query execute
    'select j.jobname::text from cron.job j
     where not exists (select from ops.expectations e where e.cron_job = j.jobname)
     order by 1';
end
$$;

-- Weekly report --------------------------------------------------------------------------------

-- The four weekly measures for the week (Monday to Sunday, in identity.day_time_zone)
-- that starts on week_of, or the last full week. value and total are counts:
--   active_members           members with an active day (value)
--   new_members              accounts made that week that are now past the gate (value)
--   member_posts             posts by members (total), those tagged Kouri-Vini (value)
--   cases_closed_within_24h  cases opened that week (total), closed within 24 hours (value)
create function ops.weekly_report(week_of date default null)
returns table (measure text, week_start date, value bigint, total bigint)
language sql
stable
set search_path = ''
begin atomic
  with tz as (
    select identity.config_text('identity.day_time_zone', 'America/Chicago') as zone
  ),
  w as (
    select d as day0,
           (d::timestamp at time zone tz.zone) as t0,
           ((d + 7)::timestamp at time zone tz.zone) as t1
    from tz cross join lateral (
      select coalesce(weekly_report.week_of,
        (date_trunc('week', now() at time zone tz.zone))::date - 7) as d
    ) x
  )
  select 'active_members', w.day0,
    (select count(distinct ad.account_id) from identity.active_days ad
     where ad.day >= w.day0 and ad.day < w.day0 + 7), null::bigint
  from w
  union all
  select 'new_members', w.day0,
    (select count(*) from identity.accounts ac
     where ac.created_at >= w.t0 and ac.created_at < w.t1
       and ac.access_state in ('active', 'suspended')), null::bigint
  from w
  union all
  select 'member_posts', w.day0,
    (select count(*) from content.posts po
     where po.created_at >= w.t0 and po.created_at < w.t1
       and po.account_id is not null and po.subject_type is null and po.state <> 'deleted'
       and po.content_language = 'lou'),
    (select count(*) from content.posts po
     where po.created_at >= w.t0 and po.created_at < w.t1
       and po.account_id is not null and po.subject_type is null and po.state <> 'deleted')
  from w
  union all
  select 'cases_closed_within_24h', w.day0,
    (select count(*) from moderation.cases ca
     where ca.opened_at >= w.t0 and ca.opened_at < w.t1
       and ca.closed_at is not null and ca.closed_at <= ca.opened_at + interval '24 hours'),
    (select count(*) from moderation.cases ca
     where ca.opened_at >= w.t0 and ca.opened_at < w.t1)
  from w;
end;

-- Privileges and api wrappers (service role only) ---------------------------------------------

revoke execute on all functions in schema ops from public, anon, authenticated;
grant execute on all functions in schema ops to service_role;

create function api.health_checks()
returns table (
  check_key text, kind text, status text, observed bigint, items bigint, detail text,
  level text, owner text, runbook text
)
language sql
stable
security definer
set search_path = ''
as $$ select * from ops.health_checks() $$;

create function api.weekly_report(week_of date default null)
returns table (measure text, week_start date, value bigint, total bigint)
language sql
stable
security definer
set search_path = ''
as $$ select * from ops.weekly_report(weekly_report.week_of) $$;

revoke execute on function api.health_checks(), api.weekly_report(date)
from public, anon, authenticated;
grant execute on function api.health_checks(), api.weekly_report(date) to service_role;

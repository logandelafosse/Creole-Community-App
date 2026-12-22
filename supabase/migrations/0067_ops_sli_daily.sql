-- 0067 ops: the daily SLO roll-up (monitoring plan v2, M5 part; sections 2.1 and 2.2).
--
-- * ops.slis declares each server-side SLI: its target, and how many events a window
--   needs before a percentage is shown (plan rule 1: 200, or 1,000 for a 99.9% target;
--   below that only counts are shown).
-- * ops.sli_daily keeps one row per SLI and day (in identity.day_time_zone, like the
--   weekly report): good and total counts only, never ids or text.
-- * ops.roll_up_sli(day) counts one day and upserts its rows, so it can be run again.
--   ops.sli_daily_tick() rolls up the last three complete days each morning (a missed
--   run is filled by the next one) and records the run in kernel.job_runs as
--   ops_sli_daily; cron kv-ops-sli-daily runs it, watched by job_ops_sli_daily.
-- * ops.sli_report(days, as_of) sums a rolling window (28 days by default) and applies
--   the small-numbers rule; api.sli_report is the service-role wrapper (the admin Health
--   screen, M8, reads it later).
--
-- SLIs rolled up today (the ones our own tables can count now):
--   outbox_fresh       events delivered within 120 s of creation / events created that day
--                      (F5, F7). An event not delivered yet counts as late.
--   screening_timely   posts written that day (created or last edited) that are now
--                      passed or flagged, with their screening stored within 5 minutes of
--                      that write / such posts (an edit waiting for its screening keeps
--                      the old screening row, so the post's own state is checked too), leaving out deleted posts and posts with nothing to screen
--                      (screening_state skipped) (F4). A day on which a sweep found
--                      screening off (no provider key) gets no row: posts wait by design.
--   reminders_on_time  event reminders sent within 10 minutes of when they could first be
--                      sent / reminders due that day (F12). That is due_at, or later when
--                      the event was made, first answered or last changed inside the lead
--                      time (events.scan_reminders can only remind from then). A reminder
--                      never sent has no row in events.reminders.
-- Not yet: push sent (needs notifications.push_log), sync runs ok (sync-sources writes no
-- job_runs yet, M11). Retention of sli_daily (plan question 11, suggested 13 months) is
-- not decided, so nothing is pruned.

create table ops.slis (
  sli text primary key check (sli ~ '^[a-z][a-z0-9_]*$'),
  target numeric not null check (target > 0 and target < 1),
  -- Events a window needs before its percentage is shown.
  min_events integer not null check (min_events > 0),
  description text not null check (length(btrim(description)) > 0)
);
alter table ops.slis enable row level security;
revoke all on ops.slis from public, anon, authenticated;
grant select on ops.slis to service_role;

insert into ops.slis (sli, target, min_events, description) values
  ('outbox_fresh', 0.99, 200, 'Events delivered within 120 s of creation'),
  ('screening_timely', 0.99, 200, 'Posts screened within 5 minutes of their last write'),
  ('reminders_on_time', 0.99, 200, 'Event reminders sent within 10 minutes of due time');

create table ops.sli_daily (
  day date not null,
  sli text not null references ops.slis (sli),
  good bigint not null check (good >= 0),
  total bigint not null check (total >= good),
  rolled_at timestamptz not null default now(),
  primary key (day, sli)
);
alter table ops.sli_daily enable row level security;
revoke all on ops.sli_daily from public, anon, authenticated;
grant select on ops.sli_daily to service_role;

-- Finds a day's events without reading the whole outbox.
create index domain_events_created on kernel.domain_events (created_at);

insert into ops.expectations
  (key, kind, subject, cron_job, watched, warn_after, fail_after, fail_count, level, owner, runbook)
values
  ('job_ops_sli_daily', 'job', 'ops_sli_daily', 'kv-ops-sli-daily', true,
   '25 hours', '28 hours', 1, 'ticket', 'logan', 'docs/runbook/job-failure.md');

-- Counts one day and upserts its rows; returns how many rows it wrote.
create function ops.roll_up_sli(day date)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  zone text := identity.config_text('identity.day_time_zone', 'America/Chicago');
  lo timestamptz := (roll_up_sli.day::timestamp at time zone zone);
  hi timestamptz := ((roll_up_sli.day + 1)::timestamp at time zone zone);
  written integer := 0;
  n integer;
begin
  if roll_up_sli.day is null then
    raise exception 'kv:invalid';
  end if;

  insert into ops.sli_daily as s (day, sli, good, total)
  select roll_up_sli.day, 'outbox_fresh',
         count(*) filter (where d.delivered_at <= d.created_at + interval '120 seconds'),
         count(*)
  from kernel.domain_events d
  where d.created_at >= lo and d.created_at < hi
  on conflict on constraint sli_daily_pkey do update
    set good = excluded.good, total = excluded.total, rolled_at = now();
  get diagnostics n = row_count;
  written := written + n;

  if exists (
    select from kernel.job_runs r
    where r.job = 'screening-sweep' and r.started_at >= lo and r.started_at < hi
      and r.stats ->> 'off' = 'true'
  ) then
    delete from ops.sli_daily s where s.day = roll_up_sli.day and s.sli = 'screening_timely';
  else
    insert into ops.sli_daily as s (day, sli, good, total)
    select roll_up_sli.day, 'screening_timely',
           count(*) filter (where p.screening_state in ('passed', 'flagged')
             and sc.state in ('passed', 'flagged')
             and sc.screened_at <= coalesce(p.edited_at, p.created_at) + interval '5 minutes'),
           count(*)
    from content.posts p
    left join moderation.screenings sc
      on sc.subject_type = 'post' and sc.subject_id = p.post_id
    where coalesce(p.edited_at, p.created_at) >= lo
      and coalesce(p.edited_at, p.created_at) < hi
      and p.state <> 'deleted' and p.screening_state <> 'skipped'
    on conflict on constraint sli_daily_pkey do update
      set good = excluded.good, total = excluded.total, rolled_at = now();
    get diagnostics n = row_count;
    written := written + n;
  end if;

  insert into ops.sli_daily as s (day, sli, good, total)
  select roll_up_sli.day, 'reminders_on_time',
         count(*) filter (where r.sent_at <= greatest(r.due_at, e.created_at, e.updated_at,
           (select min(v.created_at) from events.rsvps v where v.event_id = r.event_id))
           + interval '10 minutes'),
         count(*)
  from events.reminders r
  join events.events e on e.event_id = r.event_id
  where r.due_at >= lo and r.due_at < hi
  on conflict on constraint sli_daily_pkey do update
    set good = excluded.good, total = excluded.total, rolled_at = now();
  get diagnostics n = row_count;
  written := written + n;

  return written;
end
$$;

-- Each morning: the last three complete days, recorded in kernel.job_runs. An error rolls
-- the whole run back and leaves no row, so the check shows it as a missed run.
create function ops.sli_daily_tick()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  run_id bigint := kernel.start_job('ops_sli_daily');
  today date := (now() at time zone
    identity.config_text('identity.day_time_zone', 'America/Chicago'))::date;
  rows_written integer := 0;
  d date;
begin
  for d in select today - g from generate_series(1, 3) g loop
    rows_written := rows_written + ops.roll_up_sli(d);
  end loop;
  perform kernel.finish_job(run_id, 'ok',
    jsonb_build_object('days', 3, 'rows', rows_written, 'last_day', today - 1));
  return run_id;
end
$$;

-- Run by cron (as the owner) or by hand from the SQL editor; no API role writes sli_daily.
revoke execute on function ops.roll_up_sli(date), ops.sli_daily_tick()
  from public, anon, authenticated, service_role;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    -- 07:10 UTC: after midnight in Chicago all year (05:00 or 06:00 UTC), with time for
    -- the last events of the day to be delivered.
    perform cron.schedule('kv-ops-sli-daily', '10 7 * * *', 'select ops.sli_daily_tick()');
  end if;
end
$$;

-- The window --------------------------------------------------------------------------------

-- Sums the days rolled up in the window of `days` days ending on as_of (default
-- yesterday). pct is shown only when the window holds at least min_events events (plan
-- rule 1); below that, good and total are the answer. meets is null when pct is.
create function ops.sli_report(days integer default 28, as_of date default null)
returns table (
  sli text, target numeric, window_start date, window_end date, days_rolled_up bigint,
  good bigint, total bigint, pct numeric, meets boolean
)
language sql
stable
set search_path = ''
as $$
  with w as (
    select x.e - (greatest(1, least(400, coalesce(sli_report.days, 28))) - 1) as s, x.e
    from (select coalesce(sli_report.as_of,
      (now() at time zone identity.config_text('identity.day_time_zone', 'America/Chicago'))
        ::date - 1) as e) x
  ),
  sums as (
    select d.sli, count(*) as n, sum(d.good)::bigint as good, sum(d.total)::bigint as total
    from ops.sli_daily d cross join w
    where d.day between w.s and w.e
    group by d.sli
  )
  select l.sli, l.target, w.s, w.e, coalesce(m.n, 0), coalesce(m.good, 0), coalesce(m.total, 0),
         case when coalesce(m.total, 0) >= l.min_events
              then round(100.0 * m.good / m.total, 2) end,
         case when coalesce(m.total, 0) >= l.min_events
              then m.good >= l.target * m.total end
  from ops.slis l
  cross join w
  left join sums m on m.sli = l.sli
  order by l.sli
$$;

create function api.sli_report(days integer default 28, as_of date default null)
returns table (
  sli text, target numeric, window_start date, window_end date, days_rolled_up bigint,
  good bigint, total bigint, pct numeric, meets boolean
)
language sql
stable
security definer
set search_path = ''
as $$ select * from ops.sli_report(sli_report.days, sli_report.as_of) $$;

revoke execute on function ops.sli_report(integer, date), api.sli_report(integer, date)
  from public, anon, authenticated;
grant execute on function ops.sli_report(integer, date), api.sli_report(integer, date)
  to service_role;

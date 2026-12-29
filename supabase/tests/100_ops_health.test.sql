-- K106 (monitoring plan M14 + M4): ops.expectations drives api.health_checks().
-- Each check passes on a quiet, healthy database and fails when its condition
-- is simulated. The acceptance test: an undelivered domain_events row older
-- than the threshold (the dispatcher stopped) fires the outbox lag check.
-- ops.weekly_report() counts from ids and timestamps only: its dependencies
-- (pg_depend, recorded for a SQL-standard body) name no text column.
begin;
select plan(70);

create function pg_temp.checks()
returns table (check_key text, kind text, status text, level text, observed bigint, items bigint, detail text)
language plpgsql as $$
begin
  perform tests.set_service();
  return query select h.check_key, h.kind, h.status, h.level, h.observed, h.items, h.detail
    from api.health_checks() h;
  perform tests.reset_role();
end $$;

create function pg_temp.status(key text) returns text
language sql as $$ select c.status from pg_temp.checks() c where c.check_key = status.key $$;

-- status:level:detail
create function pg_temp.result(key text) returns text
language sql as $$
  select c.status || ':' || c.level || ':' || c.detail from pg_temp.checks() c
  where c.check_key = result.key $$;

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

-- A time in the report's zone.
create function pg_temp.at(t text) returns timestamptz
language sql as $$ select t::timestamp at time zone 'America/Chicago' $$;

-- Structure -----------------------------------------------------------------------------------

select has_table('ops', 'expectations', 'ops.expectations exists');
select has_function('api', 'health_checks', 'api.health_checks exists');
select has_function('api', 'weekly_report', array['date'], 'api.weekly_report(date) exists');

select is(
  array(select e.key from ops.expectations e
        where e.key in ('outbox_lag', 'sync_sources', 'purge_overdue', 'moderation_cases')
        order by 1),
  array['moderation_cases', 'outbox_lag', 'purge_overdue', 'sync_sources'],
  'the outbox lag, sync, purge and queue alerts are declared');
select is(
  (select count(*) from ops.expectations e where e.kind = 'job' and e.watched), 16::bigint,
  'cron job failures are declared, one watched row per job whose runs can show a failure');
select is(
  array(select e.key from ops.expectations e where not e.watched order by 1),
  array['job_events_reminders', 'job_robot_block', 'job_robot_comment', 'job_robot_going',
        'job_robot_home', 'job_robot_join_group', 'job_robot_leak', 'job_robot_message', 'job_robot_photo', 'job_robot_post',
        'job_robot_report', 'job_robot_sign_in'],
  'event reminders are declared but not checked yet, nor the robots until they are on');
select is(
  array(select e.key || ':' || e.level || ':' || (extract(epoch from e.warn_after) / 60)::int || ':'
               || (extract(epoch from e.fail_after) / 60)::int || ':' || e.fail_count
        from ops.expectations e where e.key in ('job_send_push', 'job_screening_sweep')
        order by 1),
  array['job_screening_sweep:ticket:35:50:3', 'job_send_push:page:5:10:3'],
  'send-push pages like the dispatcher; the sweep opens a ticket (plan 3.6)');

select is(
  array(select e.key from ops.expectations e
        where length(btrim(e.owner)) = 0 or e.runbook !~ '^docs/runbook/[a-z0-9-]+\.md$'),
  '{}'::text[], 'every expectation has an owner and a runbook page');
select is(
  array(select distinct e.owner from ops.expectations e), array['logan'],
  'Logan owns every alert (the only operator)');

-- Every kv- cron job scheduled by the migrations has a row. The list is checked here; the
-- runbook Jest test checks it against the migrations, and on a database with pg_cron the
-- next test reads cron.job itself.
select is(
  array(select j from unnest(array[
    'kv-dispatch-events', 'kv-send-push', 'kv-screening-sweep', 'kv-identity-cleanup-pending',
    'kv-media-cleanup', 'kv-moderation-prune-rate-counters', 'kv-sources-sync',
    'kv-events-reminders', 'kv-moderation-end-suspensions', 'kv-moderation-expire-evidence',
    'kv-delete-account', 'kv-ops-sli-daily', 'kv-ops-prune', 'kv-feedback-prune',
    'kv-feedback-erase', 'kv-notifications-prune', 'kv-health-watch', 'kv-photo-backup',
    'kv-robot-check']) j
    where not exists (select from ops.expectations e where e.cron_job = j)),
  '{}'::text[], 'every scheduled cron job has an expectation row');
select case
  when to_regclass('cron.job') is null then skip('pg_cron is not installed here (CI has it)', 1)
  else is(
    array(select ops.unwatched_cron_jobs()), '{}'::text[],
    'every row of cron.job has an expectation row')
end;

-- Who may call -----------------------------------------------------------------------------------

select ok(not pg_temp.can_run('anon', 'select * from api.health_checks()'),
  'a visitor cannot read the health checks');
select ok(not pg_temp.can_run('member', 'select * from api.health_checks()'),
  'a member cannot read the health checks');
select ok(pg_temp.can_run('service', 'select * from api.health_checks()'),
  'the server reads the health checks');
select ok(not pg_temp.can_run('anon', 'select * from api.weekly_report(null)'),
  'a visitor cannot read the weekly report');
select ok(not pg_temp.can_run('member', 'select * from api.weekly_report(null)'),
  'a member cannot read the weekly report');
select ok(pg_temp.can_run('service', 'select * from api.weekly_report(null)'),
  'the server reads the weekly report');
select ok(not pg_temp.can_run('anon', 'select * from ops.expectations'),
  'a visitor cannot read ops.expectations');

-- A fresh database ----------------------------------------------------------------------------------
-- No job has run yet and no source has synced: every watched job warns (never_ran) until
-- its fail_after has passed since its row was made, and the never-synced feed warns.

delete from kernel.job_runs;
update ops.expectations set created_at = now();
update sources.sync_state set last_run_at = null, last_ok_at = null, last_error = null,
  events_ok_at = null, events_error = null;
select is(
  array(select c.check_key || ':' || c.status || ':' || c.detail from pg_temp.checks() c
        where c.kind in ('job', 'sync') order by c.check_key collate "C"),
  array['job_delete_account:warn:never_ran', 'job_dispatch_events:warn:never_ran',
        'job_events_reminders:skip:not_recorded', 'job_feedback_erase:warn:never_ran',
        'job_feedback_prune:warn:never_ran', 'job_health_watch:warn:never_ran',
        'job_identity_cleanup_pending:warn:never_ran',
        'job_media_cleanup:warn:never_ran', 'job_moderation_end_suspensions:warn:never_ran',
        'job_moderation_expire_evidence:warn:never_ran',
        'job_moderation_prune_rate_counters:warn:never_ran',
        'job_notifications_prune:warn:never_ran', 'job_ops_prune:warn:never_ran',
        'job_ops_sli_daily:warn:never_ran', 'job_photo_backup:warn:never_ran',
        'job_robot_block:skip:not_recorded', 'job_robot_comment:skip:not_recorded',
        'job_robot_going:skip:not_recorded', 'job_robot_home:skip:not_recorded',
        'job_robot_join_group:skip:not_recorded', 'job_robot_leak:skip:not_recorded',
        'job_robot_message:skip:not_recorded', 'job_robot_photo:skip:not_recorded',
        'job_robot_post:skip:not_recorded', 'job_robot_report:skip:not_recorded',
        'job_robot_sign_in:skip:not_recorded',
        'job_screening_sweep:warn:never_ran', 'job_send_push:warn:never_ran',
        'sync_sources:warn:failing_sources'],
  'a fresh database: jobs that never ran and the feed never synced warn');
update ops.expectations set created_at = now() - interval '29 hours'
where key = 'job_identity_cleanup_pending';
select is(pg_temp.result('job_identity_cleanup_pending'), 'fail:ticket:never_ran',
  'a daily job that has not run 29 hours after its row was made fails');
update ops.expectations set created_at = now() - interval '11 minutes'
where key = 'job_dispatch_events';
select is(pg_temp.result('job_dispatch_events'), 'fail:page:never_ran',
  'a dispatcher that has not run 11 minutes after its row was made pages');
update ops.expectations set created_at = now() - interval '11 minutes'
where key = 'job_send_push';
select is(pg_temp.result('job_send_push'), 'fail:page:never_ran',
  'send-push that has not run 11 minutes after its row was made pages');

-- A quiet, healthy database ------------------------------------------------------------------------

update kernel.domain_events set delivered_at = now() where delivered_at is null;
insert into kernel.job_runs (job, started_at, finished_at, status)
select e.subject, now() - interval '30 seconds', now(), 'ok'
from ops.expectations e where e.kind = 'job' and e.watched;
update sources.sync_state set last_run_at = now(), last_ok_at = now(), last_error = null,
  events_error = null;

select is(
  array(select c.check_key || ':' || c.status from pg_temp.checks() c
        where c.status not in ('pass', 'skip') order by 1),
  '{}'::text[], 'every check passes on a quiet database');
select is(
  array(select c.check_key from pg_temp.checks() c where c.status = 'skip' order by 1),
  array(select e.key from ops.expectations e where not e.watched order by 1),
  'only the jobs not checked yet are skipped');
select is(
  (select count(*) from pg_temp.checks()), (select count(*) from ops.expectations),
  'one check row per expectation');

-- Outbox lag: the dispatcher stopped ------------------------------------------------------------------

insert into kernel.domain_events (event_type, payload, created_at, next_attempt_at)
values ('test.event', '{}', now() - interval '6 minutes', now() - interval '6 minutes');
select is(pg_temp.status('outbox_lag'), 'warn', 'an event waiting 6 minutes warns');
update kernel.domain_events
set created_at = now() - interval '11 minutes', next_attempt_at = now() - interval '11 minutes'
where event_type = 'test.event';
select is(pg_temp.status('outbox_lag'), 'fail', 'stopping the dispatcher fires the lag alert');
select is(
  (select c.level || ':' || c.observed || ':' || c.items || ':' || c.detail
   from pg_temp.checks() c where c.check_key = 'outbox_lag'),
  'page:660:1:lag_seconds', 'the lag alert pages, with the lag in seconds and the rows waiting');
update kernel.domain_events set delivered_at = now() where event_type = 'test.event';
select is(pg_temp.status('outbox_lag'), 'pass', 'delivered, the lag check passes again');

-- An event in its retry backoff (a route keeps failing) is a ticket, not a page.
insert into kernel.domain_events (event_type, payload, created_at, next_attempt_at, attempts)
values ('test.retry', '{}', now() - interval '20 minutes', now() + interval '5 minutes', 3);
select is(
  (select c.status || ':' || c.level || ':' || c.observed || ':' || c.items || ':' || c.detail
   from pg_temp.checks() c where c.check_key = 'outbox_lag'),
  'fail:ticket:1200:1:retry_lag_seconds', 'an event retrying for 20 minutes fails at ticket level');
update kernel.domain_events set next_attempt_at = now() - interval '1 minute'
where event_type = 'test.retry';
select is(
  (select c.status || ':' || c.level || ':' || c.observed || ':' || c.detail
   from pg_temp.checks() c where c.check_key = 'outbox_lag'),
  'pass:page:60:lag_seconds', 'once its backoff ends, a retried event counts from then');
update kernel.domain_events set delivered_at = now() where event_type = 'test.retry';

-- Cron job failures ------------------------------------------------------------------------------------

insert into kernel.job_runs (job, started_at, finished_at, status)
values ('dispatch-events', now() - interval '20 seconds', now(), 'failed');
select is(pg_temp.status('job_dispatch_events'), 'warn', 'one failed dispatcher run warns');
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('dispatch-events', now() - interval '10 seconds', now(), 'failed'),
       ('dispatch-events', now() - interval '5 seconds', now(), 'failed');
select is(pg_temp.result('job_dispatch_events'), 'fail:page:failed_runs',
  'three failed dispatcher runs in a row page');
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('dispatch-events', now(), now(), 'ok');
select is(pg_temp.status('job_dispatch_events'), 'pass', 'an ok run clears the failures');

-- A failure does not hide the age: ok 3 hours ago, failed 2 hours ago, then nothing.
delete from kernel.job_runs where job = 'dispatch-events';
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('dispatch-events', now() - interval '3 hours', now() - interval '3 hours', 'ok'),
       ('dispatch-events', now() - interval '2 hours', now() - interval '2 hours', 'failed');
select is(pg_temp.result('job_dispatch_events'), 'fail:page:since_last_run',
  'one failed run and no run since for 2 hours pages');

-- Stuck runs: only a run with no finished run after it, and at ticket level.
delete from kernel.job_runs where job = 'dispatch-events';
insert into kernel.job_runs (job, started_at, status)
values ('dispatch-events', now() - interval '30 minutes', 'running');
insert into kernel.job_runs (job, started_at, finished_at, status)
select 'dispatch-events', now() - make_interval(mins => g), now() - make_interval(mins => g), 'ok'
from generate_series(1, 29) g;
select is(pg_temp.status('job_dispatch_events'), 'pass',
  'a run stuck 30 minutes ago followed by 29 ok runs passes');
delete from kernel.job_runs where job = 'dispatch-events';
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('dispatch-events', now() - interval '13 minutes', now() - interval '13 minutes', 'ok');
insert into kernel.job_runs (job, started_at, status)
values ('dispatch-events', now() - interval '12 minutes', 'running'),
       ('dispatch-events', now() - interval '30 seconds', 'running');
select is(pg_temp.result('job_dispatch_events'), 'fail:ticket:stuck_run',
  'a stuck dispatcher run is a ticket, not a page');

delete from kernel.job_runs where job = 'moderation_end_suspensions';
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('moderation_end_suspensions', now() - interval '25 minutes', now() - interval '25 minutes', 'ok');
insert into kernel.job_runs (job, started_at, status)
values ('moderation_end_suspensions', now() - interval '20 minutes', 'running');
select is(pg_temp.result('job_moderation_end_suspensions'), 'fail:ticket:stuck_run',
  'a run stuck for 20 minutes with no later run fails (ticket)');

-- send-push and the sweep (0066): three failed runs in a row fail, at their own level.
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('send-push', now() - interval '3 seconds', now(), 'failed'),
       ('send-push', now() - interval '2 seconds', now(), 'failed');
select is(pg_temp.result('job_send_push'), 'warn:page:failed_runs',
  'two failed send-push runs warn');
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('send-push', now() - interval '1 second', now(), 'failed');
select is(pg_temp.result('job_send_push'), 'fail:page:failed_runs',
  'three failed send-push runs in a row page');
delete from kernel.job_runs where job = 'screening-sweep';
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('screening-sweep', now() - interval '40 minutes', now() - interval '40 minutes', 'ok');
select is(pg_temp.result('job_screening_sweep'), 'warn:ticket:since_last_run',
  'a sweep 40 minutes ago warns (two missed sweeps)');
update kernel.job_runs set started_at = now() - interval '55 minutes'
where job = 'screening-sweep';
select is(pg_temp.result('job_screening_sweep'), 'fail:ticket:since_last_run',
  'no sweep in 55 minutes fails (ticket)');
insert into kernel.job_runs (job, started_at, finished_at, status)
select 'screening-sweep', now() - make_interval(mins => g), now(), 'failed'
from generate_series(1, 3) g;
select is(pg_temp.result('job_screening_sweep'), 'fail:ticket:failed_runs',
  'three failed sweeps in a row fail (ticket)');

insert into kernel.job_runs (job, started_at, finished_at, status)
values ('media-cleanup', now(), now(), 'failed');
select is(pg_temp.status('job_media_cleanup'), 'fail', 'one failed daily run fails');

delete from kernel.job_runs where job = 'identity_cleanup_pending';
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('identity_cleanup_pending', now() - interval '30 hours', now() - interval '30 hours', 'ok');
select is(pg_temp.status('job_identity_cleanup_pending'), 'fail', 'a daily job with no run in 30 hours fails');

-- Sync failure ------------------------------------------------------------------------------------------
-- Thresholds are 3 and 6 times sources.sync_interval_minutes (here set to 10 minutes).

update kernel.config set value = '10' where key = 'sources.sync_interval_minutes';
update sources.sync_state set last_ok_at = now() - interval '25 minutes' where source_key = 'jou_jordi';
select is(pg_temp.status('sync_sources'), 'pass', 'a feed synced 2.5 intervals ago passes');
update sources.sync_state set last_ok_at = now() - interval '35 minutes' where source_key = 'jou_jordi';
select is(pg_temp.status('sync_sources'), 'warn', 'a feed last synced 3.5 intervals ago warns');
update sources.sync_state set last_ok_at = now() - interval '65 minutes' where source_key = 'jou_jordi';
select is(pg_temp.status('sync_sources'), 'fail', 'a feed last synced 6.5 intervals ago fails');
update kernel.config set value = '30' where key = 'sources.sync_interval_minutes';
select is(pg_temp.status('sync_sources'), 'pass', 'the same feed passes with a 30-minute interval');

update sources.sync_state set last_error = 'fetch:timeout', last_ok_at = now() - interval '10 minutes'
where source_key = 'jou_jordi';
select is(pg_temp.status('sync_sources'), 'warn', 'a failed fetch after a recent good one warns');
update sources.sync_state set last_ok_at = now() - interval '4 hours' where source_key = 'jou_jordi';
select is(pg_temp.status('sync_sources'), 'fail', 'a source failing for 4 hours fails');
update sources.sync_state set last_error = null, last_ok_at = now() where source_key = 'jou_jordi';
insert into sources.sync_state (source_key, last_run_at, last_error)
values ('nouzot', now(), 'fetch:http_500')
on conflict (source_key) do update set last_run_at = now(), last_ok_at = null,
  last_error = excluded.last_error;
select is(pg_temp.status('sync_sources'), 'fail', 'an import that has never succeeded and failed fails');
update sources.sync_state set last_error = null, last_ok_at = now() where source_key = 'nouzot';
update sources.sync_state set events_error = 'fetch:timeout' where source_key = 'jou_jordi';
select is(pg_temp.status('sync_sources'), 'warn', 'a failed events feed warns');
update sources.sync_state set events_error = null;
select is(pg_temp.status('sync_sources'), 'pass', 'all sources good, the sync check passes');
update sources.sync_state set last_ok_at = null, last_run_at = null where source_key = 'jou_jordi';
select is(pg_temp.status('sync_sources'), 'warn', 'a feed never synced warns');
update sources.sync_state set last_ok_at = now(), last_run_at = now() where source_key = 'jou_jordi';

-- Purge failure ------------------------------------------------------------------------------------------

select tests.make_member('purge-late@example.test') as id \gset late_
select ok(identity.request_deletion(:'late_id') is not null, 'the account asks for deletion');
update identity.accounts set purge_at = now() - interval '27 hours' where account_id = :'late_id';
select is(pg_temp.status('purge_overdue'), 'warn', 'an account 27 hours past its purge time warns');
update identity.accounts set purge_at = now() - interval '3 days' where account_id = :'late_id';
select is(pg_temp.status('purge_overdue'), 'fail', 'an account 3 days past its purge time fails');
-- The purge job skips the last admin (api.due_purges), so the check does too.
delete from identity.roles where role = 'admin';
insert into identity.roles (account_id, role) values (:'late_id', 'admin');
select is((select count(*) from api.due_purges() d where d.account_id = :'late_id'), 0::bigint,
  'the purge job does not take the last admin');
select is(pg_temp.status('purge_overdue'), 'pass', 'the last admin, overdue, is not counted');
delete from identity.roles where account_id = :'late_id';
update identity.accounts set purge_at = now() - interval '2 hours' where account_id = :'late_id';
select is(pg_temp.status('purge_overdue'), 'pass', 'an account due 2 hours ago waits for the daily run');

-- Moderation queue ---------------------------------------------------------------------------------------

insert into moderation.cases (subject_type, subject_id, scope_kind, opened_at)
values ('post', gen_random_uuid(), 'global', now() - interval '13 hours');
select is(pg_temp.status('moderation_cases'), 'warn', 'a case open for 13 hours warns');
insert into moderation.cases (subject_type, subject_id, scope_kind, opened_at)
values ('post', gen_random_uuid(), 'global', now() - interval '25 hours');
select is(pg_temp.status('moderation_cases'), 'fail', 'a case open for 25 hours fails');
select is((select c.items from pg_temp.checks() c where c.check_key = 'moderation_cases'), 2::bigint,
  'the queue check counts the cases past the warning age');

-- Weekly report ------------------------------------------------------------------------------------------
-- The week of Monday 3 March 2025 (America/Chicago), far from anything else in the database.

select tests.make_member('weekly-a@example.test') as id \gset wa_
select tests.make_member('weekly-b@example.test') as id \gset wb_
select tests.make_member('weekly-old@example.test') as id \gset wo_
select tests.make_account('weekly-pending@example.test') as id \gset wp_
update identity.accounts set created_at = pg_temp.at('2025-03-05 12:00')
where account_id in (:'wa_id', :'wp_id');
update identity.accounts set created_at = pg_temp.at('2025-03-09 23:30') where account_id = :'wb_id';
update identity.accounts set created_at = pg_temp.at('2025-03-02 23:30') where account_id = :'wo_id';

insert into identity.active_days (account_id, day) values
  (:'wa_id', '2025-03-03'), (:'wa_id', '2025-03-06'),  -- one member, two days
  (:'wb_id', '2025-03-09'),                              -- Sunday, the last day
  (:'wo_id', '2025-03-02'), (:'wo_id', '2025-03-10');   -- the weeks before and after

insert into content.posts (author_actor_id, account_id, link_url, content_language, state,
                           deleted_at, created_at)
select a.actor_id, a.account_id, 'https://example.test/' || p.n, p.lang, p.state,
       case when p.state = 'deleted' then pg_temp.at(p.at) end, pg_temp.at(p.at)
from actors.actors a
cross join (values
  (1, 'lou', 'published', '2025-03-05 10:00'),
  (2, 'en', 'published', '2025-03-06 10:00'),
  (3, 'lou', 'held', '2025-03-07 10:00'),
  (4, 'lou', 'deleted', '2025-03-05 11:00'),     -- deleted: not counted
  (5, 'lou', 'published', '2025-03-02 23:00'),   -- the week before
  (6, 'en', 'published', '2025-03-10 00:30')     -- the week after
) p (n, lang, state, at)
where a.account_id = :'wa_id';

insert into moderation.cases (subject_type, subject_id, scope_kind, state, opened_at, closed_at)
values
  ('post', gen_random_uuid(), 'global', 'resolved', pg_temp.at('2025-03-04 10:00'),
   pg_temp.at('2025-03-04 20:00')),                                  -- closed in 10 hours
  ('post', gen_random_uuid(), 'global', 'dismissed', pg_temp.at('2025-03-05 10:00'),
   pg_temp.at('2025-03-06 11:00')),                                  -- closed after 25 hours
  ('post', gen_random_uuid(), 'global', 'open', pg_temp.at('2025-03-08 10:00'), null),
  ('post', gen_random_uuid(), 'global', 'resolved', pg_temp.at('2025-03-02 10:00'),
   pg_temp.at('2025-03-02 11:00'));                                  -- the week before

create temp table report as select * from ops.weekly_report('2025-03-03');
select is(
  array(select r.measure || ':' || r.week_start || ':' || r.value || '/' || coalesce(r.total::text, '-')
        from report r order by r.measure),
  array['active_members:2025-03-03:2/-', 'cases_closed_within_24h:2025-03-03:1/3',
        'member_posts:2025-03-03:2/3', 'new_members:2025-03-03:2/-'],
  'the weekly report: 2 active members, 2 new members past the gate (not the pending one), '
  '3 member posts with 2 tagged Kouri-Vini (not the deleted one or other weeks), '
  'and 1 of 3 cases closed within 24 hours');
select is(
  (select count(*) from ops.weekly_report(null) r
   where r.week_start = (date_trunc('week', now() at time zone 'America/Chicago'))::date - 7),
  4::bigint, 'without a date, the report covers the last full week');

-- The report never reads text: its body depends on no text column (pg_depend), and its
-- source and its api wrapper's name none.
select is(
  array(select format('%s.%s', d.refobjid::regclass, a.attname)
        from pg_depend d
        join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
        where d.classid = 'pg_proc'::regclass
          and d.objid = 'ops.weekly_report(date)'::regprocedure
          and d.refobjsubid > 0
          and (a.attname in ('text', 'note', 'snapshot', 'bio', 'display_name', 'body_en',
                             'body_fr', 'body_lou', 'proof_text', 'headline', 'teaser')
               or a.atttypid = 'text'::regtype and a.attname not in (
                 'content_language', 'state', 'subject_type', 'access_state'))),
  '{}'::text[], 'the weekly report depends on no text content column');
select ok(
  (select count(*) from pg_depend d
   where d.classid = 'pg_proc'::regclass and d.objid = 'ops.weekly_report(date)'::regprocedure
     and d.refobjid = 'content.posts'::regclass and d.refobjsubid > 0) > 0,
  'column dependencies are recorded for the report (so the test above means something)');
select doesnt_match(
  pg_get_functiondef('ops.weekly_report(date)'::regprocedure),
  '(messaging\.messages|\.text\M|\mbody_|\mnote\M|\msnapshot\M)',
  'the report source names no message table or text column');
select doesnt_match(
  pg_get_functiondef('api.weekly_report(date)'::regprocedure),
  '(messaging\.|content\.|\.text\M|\mbody_|\mnote\M|\msnapshot\M)',
  'the api wrapper only calls ops.weekly_report');

select * from finish();
rollback;

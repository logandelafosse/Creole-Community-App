-- K106 (monitoring plan M14 + M4): ops.expectations drives api.health_checks().
-- Each check passes on a quiet, healthy database and fails when its condition
-- is simulated. The acceptance test: an undelivered domain_events row older
-- than the threshold (the dispatcher stopped) fires the outbox lag check.
-- ops.weekly_report() counts from ids and timestamps only: its dependencies
-- (pg_depend, recorded for a SQL-standard body) name no text column.
begin;
select plan(49);

create function pg_temp.checks() returns table (check_key text, status text, observed bigint, items bigint, detail text)
language plpgsql as $$
begin
  perform tests.set_service();
  return query select h.check_key, h.status, h.observed, h.items, h.detail from api.health_checks() h;
  perform tests.reset_role();
end $$;

create function pg_temp.status(key text) returns text
language sql as $$ select c.status from pg_temp.checks() c where c.check_key = status.key $$;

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
select ok(
  (select count(*) from ops.expectations e where e.kind = 'job' and e.watched) >= 7,
  'cron job failures are declared, one row per job that records runs');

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
    'kv-delete-account']) j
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
select ok(not pg_temp.can_run('member', 'select * from api.weekly_report(null)'),
  'a member cannot read the weekly report');
select ok(not pg_temp.can_run('anon', 'select * from ops.expectations'),
  'a visitor cannot read ops.expectations');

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
  'only jobs that record no runs yet are skipped');
select is(
  (select count(*) from pg_temp.checks()), (select count(*) from ops.expectations),
  'one check row per expectation');

-- Outbox lag: the dispatcher stopped ------------------------------------------------------------------

insert into kernel.domain_events (event_type, payload, created_at)
values ('test.event', '{}', now() - interval '6 minutes');
select is(pg_temp.status('outbox_lag'), 'warn', 'an event waiting 6 minutes warns');
update kernel.domain_events set created_at = now() - interval '11 minutes'
where event_type = 'test.event';
select is(pg_temp.status('outbox_lag'), 'fail', 'stopping the dispatcher fires the lag alert');
select ok((select c.observed >= 660 and c.items = 1 from pg_temp.checks() c
           where c.check_key = 'outbox_lag'),
  'the lag check reports the lag in seconds and the rows waiting');
update kernel.domain_events set delivered_at = now() where event_type = 'test.event';
select is(pg_temp.status('outbox_lag'), 'pass', 'delivered, the lag check passes again');

-- Cron job failures ------------------------------------------------------------------------------------

insert into kernel.job_runs (job, started_at, finished_at, status)
values ('dispatch-events', now() - interval '20 seconds', now(), 'failed');
select is(pg_temp.status('job_dispatch_events'), 'warn', 'one failed dispatcher run warns');
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('dispatch-events', now() - interval '10 seconds', now(), 'failed'),
       ('dispatch-events', now() - interval '5 seconds', now(), 'failed');
select is(pg_temp.status('job_dispatch_events'), 'fail', 'three failed dispatcher runs in a row fail');
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('dispatch-events', now(), now(), 'ok');
select is(pg_temp.status('job_dispatch_events'), 'pass', 'an ok run clears the failures');

insert into kernel.job_runs (job, started_at, finished_at, status)
values ('media-cleanup', now(), now(), 'failed');
select is(pg_temp.status('job_media_cleanup'), 'fail', 'one failed daily run fails');

delete from kernel.job_runs where job = 'identity_cleanup_pending';
insert into kernel.job_runs (job, started_at, finished_at, status)
values ('identity_cleanup_pending', now() - interval '30 hours', now() - interval '30 hours', 'ok');
select is(pg_temp.status('job_identity_cleanup_pending'), 'fail', 'a daily job with no run in 30 hours fails');
delete from kernel.job_runs where job = 'identity_cleanup_pending';
select is(
  (select c.status || ':' || c.detail from pg_temp.checks() c
   where c.check_key = 'job_identity_cleanup_pending'),
  'fail:never_ran', 'a job that never ran fails');

insert into kernel.job_runs (job, started_at, status)
values ('moderation_end_suspensions', now() - interval '20 minutes', 'running');
select is(
  (select c.status || ':' || c.detail from pg_temp.checks() c
   where c.check_key = 'job_moderation_end_suspensions'),
  'fail:stuck_run', 'a run stuck for 20 minutes fails');

-- Sync failure ------------------------------------------------------------------------------------------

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

select tests.make_member('weekly@example.test') as id \gset wk_
select (date_trunc('week', now() at time zone 'America/Chicago'))::date as d \gset week_
insert into identity.active_days (account_id, day)
values (:'wk_id', (now() at time zone 'America/Chicago')::date)
on conflict do nothing;
insert into content.posts (author_actor_id, account_id, link_url, content_language)
select a.actor_id, a.account_id, 'https://example.test/' || g, case when g = 1 then 'lou' else 'en' end
from actors.actors a, generate_series(1, 2) g
where a.account_id = :'wk_id';
insert into moderation.cases (subject_type, subject_id, scope_kind, state, opened_at, closed_at)
values ('post', gen_random_uuid(), 'global', 'resolved', now() - interval '3 hours', now() - interval '1 hour');

create temp table report as select * from ops.weekly_report(:'week_d'::date);
select is(
  array(select r.measure from report r order by 1),
  array['active_members', 'cases_closed_within_24h', 'member_posts', 'new_members'],
  'the weekly report has the four measures');
select ok((select r.value >= 1 from report r where r.measure = 'active_members'),
  'active members counts members with an active day that week');
select ok((select r.value >= 1 from report r where r.measure = 'new_members'),
  'new members counts accounts that passed the gate that week');
select ok((select r.total >= 2 and r.value >= 1 from report r where r.measure = 'member_posts'),
  'member posts gives the posts and, as value, those tagged Kouri-Vini');
select ok((select r.value >= 1 and r.total >= r.value from report r
           where r.measure = 'cases_closed_within_24h'),
  'cases closed within 24 hours out of cases opened that week');

-- The report never reads text: its body depends on no text column (pg_depend), and its
-- source names none.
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
                 'content_language', 'state', 'subject_type', 'access_state', 'link_url'))),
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

select * from finish();
rollback;

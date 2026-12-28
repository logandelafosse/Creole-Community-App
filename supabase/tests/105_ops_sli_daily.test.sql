-- Monitoring plan M5 (part): the daily SLO roll-up. ops.roll_up_sli(day) counts good
-- and total per SLI for one day in identity.day_time_zone, from timestamps only, and can
-- be run again; ops.sli_daily_tick() rolls up the last three days and records its run;
-- ops.sli_report applies the small-numbers rule (plan rule 1); only the server reads it.
begin;
select plan(40);
-- The events here are on a set day, long past.
update kernel.config set value = '36500' where key = 'events.max_length_days';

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

-- A time on the test day (2026-11-10) in the report's zone.
create function pg_temp.at(t text) returns timestamptz
language sql as $$ select ('2026-11-10 ' || t)::timestamp at time zone 'America/Chicago' $$;

-- good/total of one SLI on the test day, or null when it has no row.
create function pg_temp.day(s text) returns text
language sql as $$
  select d.good || '/' || d.total from ops.sli_daily d
  where d.day = '2026-11-10' and d.sli = day.s $$;

-- Structure ---------------------------------------------------------------------------------------

select has_table('ops', 'sli_daily', 'ops.sli_daily exists');
select is(
  array(select s.sli || ':' || s.target || ':' || s.min_events from ops.slis s order by 1),
  array['outbox_fresh:0.99:200', 'reminders_on_time:0.99:200', 'screening_timely:0.99:200'],
  'three SLIs, each 99% with the 200-event rule (also listed in functions/_shared/sentry.ts)');
select is(
  array(select c.column_name::text from information_schema.columns c
        where c.table_schema = 'ops' and c.table_name = 'sli_daily' order by c.ordinal_position),
  array['day', 'sli', 'good', 'total', 'rolled_at', 'sent_at'],
  'sli_daily keeps counts and times only');
select is(
  (select e.subject || ':' || e.cron_job || ':' || e.level from ops.expectations e
   where e.key = 'job_ops_sli_daily'),
  'ops_sli_daily:kv-ops-sli-daily:ticket', 'the roll-up job has its expectation row');
-- Who may call -----------------------------------------------------------------------------------

select ok(not pg_temp.can_run('anon', 'select * from api.sli_report()'),
  'a visitor cannot read the SLO report');
select ok(not pg_temp.can_run('member', 'select * from api.sli_report()'),
  'a member cannot read the SLO report');
select ok(pg_temp.can_run('service', 'select * from api.sli_report()'),
  'the server reads the SLO report');
select ok(not pg_temp.can_run('member', 'select ops.sli_daily_tick()'),
  'a member cannot run the roll-up');
select ok(not pg_temp.can_run('service', 'select ops.roll_up_sli(current_date)'),
  'no API role runs the roll-up');
select ok(not pg_temp.can_run('anon', 'select * from ops.sli_daily'),
  'a visitor cannot read ops.sli_daily');

-- Outbox -------------------------------------------------------------------------------------------
-- On time (60 s), late (5 min), never delivered, and one each side of the day's edges.

insert into kernel.domain_events (event_type, created_at, delivered_at) values
  ('test.sli', pg_temp.at('09:00'), pg_temp.at('09:01')),
  ('test.sli', pg_temp.at('10:00'), pg_temp.at('10:00') + interval '120 seconds'),
  ('test.sli', pg_temp.at('11:00'), pg_temp.at('11:05')),
  ('test.sli', pg_temp.at('12:00'), null),
  ('test.sli', pg_temp.at('00:00'), pg_temp.at('00:00')),
  ('test.sli', pg_temp.at('00:00') - interval '1 second', pg_temp.at('00:00')),
  ('test.sli', pg_temp.at('00:00') + interval '1 day', pg_temp.at('00:00') + interval '1 day');
delete from kernel.domain_events d
where d.created_at >= pg_temp.at('00:00') and d.created_at < pg_temp.at('00:00') + interval '1 day'
  and d.event_type <> 'test.sli';

-- Screening ---------------------------------------------------------------------------------------

select tests.make_member() as id \gset m_
create temp table p (k text, post_id uuid);
grant all on p to public;
insert into content.posts (author_actor_id, account_id, text, content_language, created_at,
                           edited_at, screening_state, state, deleted_at)
values
  (actors.actor_of(:'m_id'), :'m_id', 'a', 'en', pg_temp.at('08:00'), null, 'passed', 'published', null),
  (actors.actor_of(:'m_id'), :'m_id', 'b', 'en', pg_temp.at('08:10'), null, 'flagged', 'held', null),
  (actors.actor_of(:'m_id'), :'m_id', 'c', 'en', pg_temp.at('08:20'), null, 'passed', 'published', null),
  (actors.actor_of(:'m_id'), :'m_id', 'd', 'en', pg_temp.at('08:30'), null, 'pending', 'published', null),
  (actors.actor_of(:'m_id'), :'m_id', 'e', 'en', pg_temp.at('08:40'), null, 'skipped', 'published', null),
  (actors.actor_of(:'m_id'), :'m_id', 'f', 'en', pg_temp.at('08:50'), null, 'pending', 'deleted', pg_temp.at('08:51')),
  (actors.actor_of(:'m_id'), :'m_id', 'g', 'en', pg_temp.at('00:00') - interval '1 day',
   pg_temp.at('09:00'), 'passed', 'published', null),
  (actors.actor_of(:'m_id'), :'m_id', 'h', 'en', pg_temp.at('00:00') - interval '1 day',
   pg_temp.at('09:10'), 'pending', 'published', null);
insert into p select x.text, x.post_id from content.posts x
where x.account_id = :'m_id' and x.text in ('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h');
insert into moderation.screenings (subject_type, subject_id, state, text_hash, screened_at)
select 'post', p.post_id, v.state, repeat('a', 64), v.at
from p join (values
  ('a', 'passed', pg_temp.at('08:01')),     -- on time
  ('b', 'flagged', pg_temp.at('08:14')),    -- on time
  ('c', 'passed', pg_temp.at('08:30')),     -- 10 minutes: late
  ('g', 'passed', pg_temp.at('09:02')),     -- edited today, screened 2 min after the edit
  ('h', 'passed', pg_temp.at('00:00') - interval '1 day')  -- edited today, old pass kept
) v (k, state, at) on v.k = p.k;
-- d: never screened (late); e: nothing to screen (left out); f: deleted (left out);
-- h: its edit is still waiting, so the old pass does not count (late).

-- Reminders ---------------------------------------------------------------------------------------

insert into events.events (organizer_actor_id, account_id, title, starts_at, time_zone, mode,
                           online_url, created_at, updated_at)
select actors.actor_of(:'m_id'), :'m_id', 'r' || g, pg_temp.at('20:00') + make_interval(mins => g),
       'America/Chicago', 'online', 'https://example.com/r', pg_temp.at('00:00') - interval '5 days',
       pg_temp.at('00:00') - interval '5 days'
from generate_series(1, 3) g;
-- r4 was made at 18:40, inside the hour before it starts: it could only be reminded then.
insert into events.events (organizer_actor_id, account_id, title, starts_at, time_zone, mode,
                           online_url, created_at, updated_at)
values (actors.actor_of(:'m_id'), :'m_id', 'r4', pg_temp.at('19:00'), 'America/Chicago',
        'online', 'https://example.com/r', pg_temp.at('18:40'), pg_temp.at('18:40'));
insert into events.reminders (event_id, due_at, sent_at)
select e.event_id, v.due, v.sent
from events.events e join (values
  ('r1', pg_temp.at('18:00'), pg_temp.at('18:01')),
  ('r2', pg_temp.at('18:10'), pg_temp.at('18:25')),
  ('r3', pg_temp.at('00:00') + interval '1 day', pg_temp.at('00:00') + interval '1 day'),
  ('r4', pg_temp.at('18:00'), pg_temp.at('18:43'))
) v (t, due, sent) on v.t = e.title
where e.account_id = :'m_id';

-- One day ----------------------------------------------------------------------------------------

select is(ops.roll_up_sli('2026-11-10'), 3, 'one day writes a row per SLI');
select is(pg_temp.day('outbox_fresh'), '3/5',
  'outbox: delivered within 120 s is good; late and undelivered are not; the day is half open');
select is(pg_temp.day('screening_timely'), '3/6',
  'screening: passed or flagged within 5 minutes of the last write is good; an edit still waiting is not; skipped and deleted are left out');
select is(pg_temp.day('reminders_on_time'), '2/3',
  'reminders: sent within 10 minutes of when they could first be sent is good');

update kernel.domain_events set delivered_at = created_at
where event_type = 'test.sli' and delivered_at is null;
select is(ops.roll_up_sli('2026-11-10'), 3, 'running a day again rewrites its rows');
select is(pg_temp.day('outbox_fresh'), '4/5', 'the second run counts the late delivery');
select is((select count(*) from ops.sli_daily d where d.day = '2026-11-10'), 3::bigint,
  'no duplicate rows');

-- A day on which a sweep found screening off has no screening row.
insert into kernel.job_runs (job, started_at, finished_at, status, stats)
values ('screening-sweep', pg_temp.at('13:00'), pg_temp.at('13:00'), 'ok',
        '{"off": true, "listed": 0, "screened": 0, "failed": 0}');
select is(ops.roll_up_sli('2026-11-10'), 2, 'with screening off, two rows');
select is(pg_temp.day('screening_timely'), null, 'and the screening row is removed');
select throws_ok($$ select ops.roll_up_sli(null) $$, 'kv:invalid', 'a day is required');

-- The window and the small-numbers rule ---------------------------------------------------------------

delete from ops.sli_daily;
insert into ops.sli_daily (day, sli, good, total) values
  ('2026-11-10', 'outbox_fresh', 150, 150),
  ('2026-11-09', 'outbox_fresh', 48, 50),
  ('2026-10-10', 'outbox_fresh', 0, 1000),
  ('2026-11-10', 'reminders_on_time', 3, 4);
select is(
  array(select r.sli || ':' || r.days_rolled_up || ':' || r.good || '/' || r.total || ':'
               || coalesce(r.pct::text, '-') || ':' || coalesce(r.meets::text, '-')
        from ops.sli_report(28, '2026-11-10') r order by 1),
  array['outbox_fresh:2:198/200:99.00:true', 'reminders_on_time:1:3/4:-:-',
        'screening_timely:0:0/0:-:-'],
  'a 28-day window: a percentage only from 200 events; a day outside the window is left out');
select is(
  (select r.window_start || '..' || r.window_end from ops.sli_report(28, '2026-11-10') r limit 1),
  '2026-10-14..2026-11-10', 'the window is 28 days ending on as_of');
update ops.sli_daily set good = 47 where day = '2026-11-09';
select is(
  (select r.pct || ':' || r.meets from ops.sli_report(28, '2026-11-10') r
   where r.sli = 'outbox_fresh'),
  '98.50:false', 'below target does not meet it');

-- The daily tick --------------------------------------------------------------------------------

delete from ops.sli_daily;
delete from kernel.job_runs where job = 'ops_sli_daily';
select ok(ops.sli_daily_tick() is not null, 'the tick runs');
select is(
  (select r.status || ':' || (r.stats ->> 'days') from kernel.job_runs r
   where r.job = 'ops_sli_daily'),
  'ok:3', 'it records an ok run over three days');
select is(
  (select count(distinct d.day) from ops.sli_daily d), 3::bigint,
  'it rolls up the last three complete days');
select is(
  (select max(d.day) from ops.sli_daily d),
  (now() at time zone 'America/Chicago')::date - 1, 'the newest day is yesterday');

-- Sent to Sentry once ---------------------------------------------------------------------------

-- Every row the server takes, as day offset:sli:good/total.
create function pg_temp.take() returns text[]
language plpgsql as $$
declare r text[];
begin
  perform tests.set_service();
  select coalesce(array_agg(((now() at time zone 'America/Chicago')::date - t.day) || ':' || t.sli
    || ':' || t.good || '/' || t.total order by t.day desc, t.sli), '{}')
  into r from api.take_sli_days() t;
  perform tests.reset_role();
  return r;
end $$;
create function pg_temp.give_back(days jsonb) returns integer
language plpgsql as $$
declare n integer;
begin
  perform tests.set_service();
  n := api.give_back_sli_days(give_back.days);
  perform tests.reset_role();
  return n;
end $$;

select ok(not pg_temp.can_run('anon', 'select * from api.take_sli_days()'),
  'a visitor cannot take the days');
select ok(not pg_temp.can_run('member', 'select * from api.take_sli_days()'),
  'a member cannot take the days');
select ok(not pg_temp.can_run('anon', $$ select api.give_back_sli_days('[]') $$),
  'a visitor cannot give days back');
select ok(not pg_temp.can_run('member', $$ select api.give_back_sli_days('[]') $$),
  'a member cannot give days back');

delete from ops.sli_daily;
insert into ops.sli_daily (day, sli, good, total)
select (now() at time zone 'America/Chicago')::date - v.ago, v.sli, v.good, v.total
from (values
  (0, 'outbox_fresh', 1, 1),
  (1, 'outbox_fresh', 9, 10),
  (1, 'reminders_on_time', 0, 0),
  (3, 'outbox_fresh', 4, 4),
  (4, 'outbox_fresh', 7, 7)
) v (ago, sli, good, total);
-- Counted by hand while its day was not over, and that day is over now.
insert into ops.sli_daily (day, sli, good, total, rolled_at)
values ((now() at time zone 'America/Chicago')::date - 2, 'outbox_fresh', 1, 1, now() - interval '2 days');
select is(pg_temp.take(),
  array['1:outbox_fresh:9/10', '1:reminders_on_time:0/0', '3:outbox_fresh:4/4'],
  'the server takes the last three days, a day with no events included; older days and days counted before they were over stay');
select is(pg_temp.take(), '{}'::text[], 'a day is taken once');

select ok(ops.roll_up_sli((now() at time zone 'America/Chicago')::date - 1) > 0,
  'the next morning rolls the same day up again');
select is(
  array(select x from unnest(pg_temp.take()) x where x like '%outbox_fresh%'),
  '{}'::text[], 'and it is not taken again');

select is(
  pg_temp.give_back(jsonb_build_array(jsonb_build_object(
    'day', (now() at time zone 'America/Chicago')::date - 3, 'sli', 'outbox_fresh'))),
  1, 'a day Sentry refused is given back');
select is(pg_temp.take(), array['3:outbox_fresh:4/4'], 'and only that day is taken again');
select is(
  pg_temp.give_back('[{"day": "2020-01-01", "sli": "outbox_fresh"}]'), 0,
  'a day that is not there changes nothing');
select is(pg_temp.give_back('[]'), 0, 'neither does an empty list');

-- Nothing but counts ------------------------------------------------------------------------------

select is(
  (select count(*) from pg_proc pr join pg_namespace n on n.oid = pr.pronamespace
   where n.nspname = 'ops' and pr.proname in ('roll_up_sli', 'sli_report', 'sli_daily_tick')
     and pr.prosrc ~ '(\mp\.text\M|messaging\.|\mbody\M|\mpayload\M)'),
  0::bigint, 'the roll-up reads no text and no event payload');

select * from finish();
rollback;

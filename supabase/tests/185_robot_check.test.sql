-- 0158: the pace, what the robot-check function is told, when each story's check fails,
-- and that a block between two robots hides what the function looks for.
begin;
select plan(52);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return 'error: ' || sqlerrm;
end $$;
create function pg_temp.told() returns jsonb
language plpgsql as $$
declare
  result jsonb;
begin
  perform tests.set_service();
  result := api.robots();
  perform tests.reset_role();
  return result;
end $$;
create function pg_temp.result(key text) returns text
language sql as $$
  select r.status || ':' || r.level || ':' || r.detail
  from ops.expectations e, ops.run_check(e) r where e.key = result.key $$;
create function pg_temp.runs(job text, variadic statuses text[]) returns void
language sql as $$
  delete from kernel.job_runs r where r.job = runs.job;
  insert into kernel.job_runs (job, started_at, finished_at, status)
  select runs.job, now() - make_interval(mins => 5 * (cardinality(statuses) - n)::int), now(), s
  from unnest(statuses) with ordinality u (s, n);
$$;

-- Off ---------------------------------------------------------------------------------------------

select is(pg_temp.told(), '{"enabled": false}'::jsonb, 'a new project has the robots off');
select ok(not ops.robot_due(), 'and no run is due');
select is(pg_temp.result('job_robot_sign_in'), 'skip:ticket:not_recorded', 'or watches for its runs');
select throws_ok('select ops.robots_every(null)', 'P0001', 'kv:invalid', 'the pace is a number');
select throws_ok('select ops.robots_every(4)', 'P0001', 'kv:invalid', 'cron asks every 5 minutes');
select throws_ok('select ops.robots_every(1441)', 'P0001', 'kv:invalid', 'and a day is the slowest');
select matches(pg_temp.as_account(tests.make_member(), 'select api.robots()::text'),
  'permission denied', 'a member can''t ask about the robots');
select matches(pg_temp.as_account(tests.make_member(), 'select ops.robots_every(15)::text'),
  'permission denied', 'or switch them on');

-- On ----------------------------------------------------------------------------------------------

update ops.expectations set created_at = now() - interval '1 day' where key like 'job_robot_%';
select is(ops.robots_every(15), 15, 'switched on');
select is(pg_temp.told() ->> 'enabled', 'true', 'the function is told so');
select is(pg_temp.told() -> 'robots', 'null'::jsonb, 'and that there is no robot yet');
select is(pg_temp.result('job_robot_sign_in'), 'warn:ticket:never_ran',
  'the first run has time to come');
update ops.expectations set created_at = now() - interval '51 minutes'
where key = 'job_robot_sign_in';
select is(pg_temp.result('job_robot_sign_in'), 'fail:ticket:never_ran', 'and is missed after 50 minutes');
select is(pg_temp.result('job_robot_home'), 'warn:ticket:never_ran',
  'the other stories have longer, since nothing is tried when signing in fails');

select pg_temp.runs('robot-home', 'ok', 'failed');
select is(pg_temp.result('job_robot_home'), 'warn:ticket:failed_runs', 'one failed try is tried again');
select pg_temp.runs('robot-home', 'ok', 'failed', 'failed');
select is(pg_temp.result('job_robot_home'), 'fail:ticket:failed_runs', 'two in a row is an alert');
select pg_temp.runs('robot-leak', 'ok', 'failed');
select is(pg_temp.result('job_robot_leak'), 'fail:page:failed_runs',
  'a block that hides nothing is an urgent alert the first time');

-- How often ----------------------------------------------------------------------------------------

create function pg_temp.last_run(job text, ago interval) returns void
language sql as $$
  update kernel.job_runs r set started_at = r.started_at - (
    select max(m.started_at) from kernel.job_runs m where m.job = last_run.job) + now() - ago
  where r.job = last_run.job $$;

delete from kernel.job_runs;
select ok(ops.robot_due(), 'the first run is due at once');
select pg_temp.runs('robot-sign-in', 'ok');
select pg_temp.last_run('robot-sign-in', '10 minutes');
select ok(not ops.robot_due(), 'the next one not after 10 minutes');
select pg_temp.last_run('robot-sign-in', '14 minutes 50 seconds');
select ok(ops.robot_due(), 'but after 15, though cron came a little early');
select pg_temp.last_run('robot-sign-in', '4 minutes 50 seconds');
select pg_temp.runs('robot-home', 'ok', 'failed');
select ok(ops.robot_due(), 'a story''s first failure is tried again at once');
select pg_temp.runs('robot-home', 'ok', 'failed', 'failed');
select ok(not ops.robot_due(), 'and not a second time, once it has alerted');
select pg_temp.runs('robot-home', 'ok');
select pg_temp.runs('robot-block', 'running');
select pg_temp.last_run('robot-block', '4 minutes 50 seconds');
select ok(ops.robot_due(), 'nor does one that was cut off wait');
select pg_temp.last_run('robot-block', '2 minutes');
select ok(not ops.robot_due(), 'but one that may still be going is left alone');
select pg_temp.last_run('robot-block', '9 minutes 50 seconds');
select ok(not ops.robot_due(), 'and it too gets one early try');
delete from kernel.job_runs where job = 'robot-block';
select pg_temp.runs('dispatch-events', 'ok', 'failed', 'running');
select pg_temp.last_run('dispatch-events', '5 minutes');
select ok(not ops.robot_due(), 'another job''s failure or cut-off run is nothing to the robots');

-- What calls the function. CI has the real Vault and pg_net, a bare database neither: what is
-- missing gets a stand-in. The call is only queued, and goes with the rest at the end.
do $$
begin
  if to_regclass('vault.decrypted_secrets') is null then
    create schema if not exists vault;
    create table vault.decrypted_secrets (name text, decrypted_secret text);
    create function vault.create_secret(secret text, name text) returns void language sql as
      'insert into vault.decrypted_secrets values ($2, $1)';
  end if;
  if not exists (select from pg_proc where pronamespace = to_regnamespace('net')::oid
                 and proname = 'http_post') then
    create schema if not exists net;
    create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds integer)
    returns bigint language sql as
      $f$ select 7::bigint where $1 = 'https://x/robot-check' and $3 ->> 'x-kv-cron-secret' = 's' $f$;
  end if;
end $$;
delete from kernel.job_runs where job = 'robot-sign-in';
select is(ops.robot_check_tick(), null, 'without the secrets nothing is called');
select vault.create_secret('https://x/', 'kv_functions_url') as _ \gset
select vault.create_secret('s', 'kv_cron_secret') as _ \gset
select vault.create_secret('z', 'other') as _ \gset
select isnt(ops.robot_check_tick(), null, 'with them, a run that is due is');
select pg_temp.runs('robot-sign-in', 'ok');
select is(ops.robot_check_tick(), null, 'and one that is not due is not');

select pg_temp.runs('robot-home', 'ok', 'failed', 'failed');
select ops.robots_every(240) as _ \gset
select is(
  (select row(warn_after, fail_after, watched)::text from ops.expectations
   where key = 'job_robot_sign_in'),
  '(08:05:00,12:05:00,t)', 'a slower pace gives the check more time');
select is(pg_temp.result('job_robot_home'), 'fail:ticket:failed_runs', 'and forgets no failure');
select pg_temp.last_run('robot-sign-in', '1 hour');
select ok(not ops.robot_due(), 'nor is a run due after an hour');
select ops.robots_every(15) as _ \gset

-- What the function is told -------------------------------------------------------------------------

select tests.make_account() as w, tests.make_account() as r, tests.make_account() as k \gset
select ops.enroll_robots(:'w', :'r', :'k') as id \gset g_
select actors.actor_of(:'w') as actor \gset w_
select actors.actor_of(:'r') as actor \gset r_
select is(
  (pg_temp.told() #- '{robots,keeper}'::text[]) - 'home_has_posts'::text,
  jsonb_build_object('enabled', true, 'group_id', :'g_id'::uuid, 'post_id', null,
    'robots', jsonb_build_object(
      'writer', jsonb_build_object('account_id', :'w'::uuid, 'actor_id', :'w_actor'::uuid),
      'reader', jsonb_build_object('account_id', :'r'::uuid, 'actor_id', :'r_actor'::uuid))),
  'who the robots are, and their group');

select pg_temp.as_account(:'w', format('select post_id::text from api.create_post(
  acting_as => %L, content_language => ''en'', text => ''Check'', "group" => %L)',
  :'w_actor', :'g_id')) as id \gset post_
select pg_temp.as_account(:'w', format('select post_id::text from api.create_post(
  acting_as => %L, content_language => ''en'', text => ''Later'', "group" => %L)',
  :'w_actor', :'g_id')) as id \gset later_
update content.posts set created_at = now() + interval '1 minute' where post_id = :'later_id';
select is(pg_temp.told() ->> 'post_id', :'post_id', 'the writer''s first post is the one that stays');

delete from content.posts where post_id not in (:'post_id', :'later_id');
select is(pg_temp.told() ->> 'home_has_posts', 'false', 'the robots'' posts don''t count for Home');
select pg_temp.as_account(:'w', format('select post_id::text from api.create_post(
  acting_as => %L, content_language => ''en'', text => ''Open'')', :'w_actor')) as id \gset open_
select is(pg_temp.told() ->> 'home_has_posts', 'false', 'even one to everyone');
select tests.make_member() as id \gset m_
select pg_temp.as_account(:'m_id', format('select post_id::text from api.create_post(
  acting_as => %L, content_language => ''en'', text => ''Hello'')', actors.actor_of(:'m_id'))) as id \gset mp_
select is(pg_temp.told() ->> 'home_has_posts', 'true', 'a member''s post does');
update content.posts set in_feed = false where post_id = :'mp_id';
select is(pg_temp.told() ->> 'home_has_posts', 'false', 'unless Home doesn''t show it');
update content.posts set in_feed = true where post_id = :'mp_id';
update actors.actors set status = 'inactive' where account_id = :'m_id';
select is(pg_temp.told() ->> 'home_has_posts', 'false', 'or its writer is gone');
update actors.actors set status = 'active' where account_id = :'m_id';
insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'mp_id');
select is(pg_temp.told() ->> 'home_has_posts', 'false', 'or a moderator hid it');

-- New rules must not stop the robots, and are nobody else's to accept.
insert into identity.rules_versions (version, body_en, published_at)
select max(version) + 1, 'New rules', now() from identity.rules_versions;
select is(
  pg_temp.as_account(:'r', 'select coalesce(rules_version_due::text, ''none'') from api.get_gate()'),
  identity.current_rules_version()::text, 'new rules wait for the robots like for anyone');
select pg_temp.told() as _ \gset
select is(
  pg_temp.as_account(:'r', 'select coalesce(rules_version_due::text, ''none'') from api.get_gate()'),
  'none', 'and the function''s next run accepts them');
select is(
  (select count(*) from identity.rules_acceptances where version = identity.current_rules_version()),
  3::bigint, 'for the robots only');

-- The block check -------------------------------------------------------------------------------------

create function pg_temp.sees(account uuid, actor uuid, post uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select count(*)::text from api.actor_view where actor_id = %L', actor))
    || ':' || pg_temp.as_account(account, format('select coalesce(unavailable, ''seen'') from api.get_post(%L)', post)) $$;
select is(pg_temp.sees(:'r', :'w_actor', :'post_id'), '1:seen', 'the reader sees the writer and the post');
select is(pg_temp.sees(:'w', :'r_actor', :'post_id'), '1:seen', 'and the writer sees the reader');
select pg_temp.as_account(:'r', format('select ''ok'' from (select api.block(%L)) x', :'w_actor')) as _ \gset
select is(pg_temp.sees(:'r', :'w_actor', :'post_id'), '0:gone', 'blocked: neither writer nor post');
select is(pg_temp.sees(:'w', :'r_actor', :'post_id'), '0:seen', 'nor the reader, for the writer');
select pg_temp.as_account(:'r', format('select ''ok'' from (select api.unblock(%L)) x', :'w_actor')) as _ \gset
select is(pg_temp.sees(:'r', :'w_actor', :'post_id'), '1:seen', 'and unblocked, all is back');

select ops.robots_every(0) as _ \gset
select is(pg_temp.result('job_robot_leak'), 'skip:page:not_recorded', 'switched off, no alert is left');

select pg_temp.runs('robot-leak', 'failed');
select pg_temp.runs('robot-sign-in', 'ok');
update kernel.job_runs set started_at = now() - interval '1 day' where job like 'robot-%';
select ops.robots_every(15) as _ \gset
select is(pg_temp.result('job_robot_leak'), 'warn:page:never_ran',
  'switched on again, a leak from before the break is not told again');
select is(pg_temp.result('job_robot_sign_in'), 'warn:ticket:never_ran', 'nor is the first run late');
select pg_temp.runs('robot-leak', 'failed');
select ops.robots_every(15) as _ \gset
select is(pg_temp.result('job_robot_leak'), 'fail:page:failed_runs',
  'switching on what is on hides nothing');

select * from finish();
rollback;

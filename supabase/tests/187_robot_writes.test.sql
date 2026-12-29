-- 0161: when the robots write, which stories an update may name, and what is cleared away after.
begin;
select plan(31);

create function pg_temp.result(key text) returns text
language sql as $$
  select r.status || ':' || r.detail
  from ops.expectations e, ops.run_check(e) r where e.key = result.key $$;
create function pg_temp.ran(job text, status text, ago interval) returns void
language sql as $$
  insert into kernel.job_runs (job, started_at, finished_at, status)
  values (ran.job, now() - ago, now() - ago, ran.status) $$;

-- When ----------------------------------------------------------------------------------------------

select is(ops.robot_stories_due(), null, 'off, nothing is due');
select throws_ok('select ops.robots_try(array[''post''])', 'P0001', 'kv:invalid',
  'and nothing can be asked for');
select ops.robots_every(15) as _ \gset
delete from kernel.job_runs;
select is(ops.robot_stories_due(),
  '{sign_in,home,block,comment,going,join_group,message,photo,post,report}'::text[],
  'the first run tries everything');
select pg_temp.ran('robot-' || s, 'ok', '16 minutes')
from unnest(array['sign-in', 'home', 'block', 'post', 'photo', 'comment', 'message', 'going',
  'report', 'join-group']) s;
select is(ops.robot_stories_due(), '{sign_in,home,block}'::text[], 'the next one only the quick stories');
select pg_temp.ran('robot-sign-in', 'ok', '5 minutes');
update kernel.job_runs set started_at = now() - interval '25 hours' where job = 'robot-post';
select is(ops.robot_stories_due(), null, 'a day later the writing waits for the next quick run');
delete from kernel.job_runs where job = 'robot-sign-in' and started_at > now() - interval '6 minutes';
select is(ops.robot_stories_due(), '{sign_in,home,block,post}'::text[], 'and goes with it');
select pg_temp.ran('robot-post', 'ok', '1 minute');
select pg_temp.ran('robot-sign-in', 'ok', '5 minutes');
select pg_temp.ran('robot-message', 'failed', '5 minutes');
select is(ops.robot_stories_due(), '{sign_in,home,block,message}'::text[],
  'a first failure is tried again at once');
select pg_temp.ran('robot-message', 'failed', '1 minute');
select is(ops.robot_stories_due(), null, 'and a second one alerts and waits');
select is(pg_temp.result('job_robot_message'), 'fail:failed_runs', 'as it does here');

delete from kernel.job_runs where job = 'robot-message';
select pg_temp.ran('robot-message', 'running', '3 minutes');
select is(ops.robot_stories_due(), null, 'one that is going on is left to it');
update kernel.job_runs set started_at = now() - interval '5 minutes' where job = 'robot-message';
select is(ops.robot_stories_due(), '{sign_in,home,block,message}'::text[],
  'one that was cut off, in an update for example, is tried again');
select pg_temp.ran('robot-message', 'running', '5 minutes');
select is(ops.robot_stories_due(), '{sign_in,home,block}'::text[], 'but only once that day');
delete from kernel.job_runs where job = 'robot-message';
select pg_temp.ran('robot-message', 'running', '40 minutes');
select pg_temp.ran('robot-message', 'ok', '30 minutes');
delete from kernel.job_runs where job = 'robot-sign-in';
select is(ops.robot_stories_due(), '{sign_in,home,block}'::text[], 'and not once it has worked');
select pg_temp.ran('robot-sign-in', 'ok', '5 minutes');

-- A story that is no longer tried ---------------------------------------------------------------------

select is(pg_temp.result('job_robot_leak'), 'warn:never_ran', 'the first leak check has time to come');
select pg_temp.ran('robot-leak', 'ok', '3 hours');
select is(pg_temp.result('job_robot_leak'), 'fail:since_last_run',
  'and is missed when it stops, though signing in goes on');
update kernel.job_runs set started_at = now() - interval '51 hours' where job = 'robot-photo';
select is(pg_temp.result('job_robot_photo'), 'fail:since_last_run', 'writing is missed after two days');

-- By name ---------------------------------------------------------------------------------------------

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
    create table net.asked (body jsonb);
    create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds integer)
    returns bigint language sql as $f$ insert into net.asked values ($2); select 7::bigint $f$;
  end if;
end $$;
select is(ops.robots_try(array['post']), null, 'without an address nothing is called');
select vault.create_secret('https://x/', 'kv_functions_url') as _ \gset
select vault.create_secret('s', 'kv_cron_secret') as _ \gset
select isnt(ops.robots_try(array['photo', 'home', 'photo']), null, 'with one, it is');
create function pg_temp.asked() returns text
language plpgsql as $$
declare
  body text;
begin
  if to_regclass('net.asked') is not null then
    execute 'select body ->> ''stories'' from net.asked' into body;
  else
    -- The real pg_net, on CI, keeps the body as bytes.
    execute 'select convert_from(body, ''utf8'')::jsonb ->> ''stories''
             from net.http_request_queue order by id desc limit 1' into body;
  end if;
  return body;
end $$;
select is(pg_temp.asked(), '["sign_in", "home", "block", "photo"]',
  'the quick stories first, and each once');
select throws_ok(format('select ops.robots_try(%L)', bad), 'P0001', 'kv:invalid', 'not ' || bad)
from unnest(array['{}', '{delete_account}', '{post,leak}', '{post,null}']) bad;

-- What is left ------------------------------------------------------------------------------------------

select tests.make_account() as w, tests.make_account() as r, tests.make_account() as k \gset
select ops.enroll_robots(:'w', :'r', :'k') as id \gset g_
select tests.make_member() as id \gset m_
create temp table made (what text, id uuid);
grant all on made to authenticated;

select tests.set_member(:'w');
insert into made select 'stays', post_id from api.create_post(
  acting_as => actors.actor_of(:'w'), content_language => 'en', text => 'Stays', "group" => :'g_id');
insert into made select 'left', post_id from api.create_post(
  acting_as => actors.actor_of(:'w'), content_language => 'en', text => 'Left', "group" => :'g_id');
insert into made select 'talk', api.open_direct(actors.actor_of(:'r'));
insert into made select 'old message', api.send((select id from made where what = 'talk'), 'Old');
insert into made select 'message', api.send((select id from made where what = 'talk'), 'New');
insert into made select 'comment', comment_id from api.add_comment(
  (select id from made where what = 'stays'), 'Left', actors.actor_of(:'w'));
select tests.set_member(:'m_id');
insert into made select 'member post', post_id from api.create_post(
  acting_as => actors.actor_of(:'m_id'), content_language => 'en', text => 'Mine');
insert into made select 'member comment', comment_id from api.add_comment(
  (select id from made where what = 'member post'), 'Mine', actors.actor_of(:'m_id'));
select tests.reset_role();
select tests.make_member() as id \gset n_
select tests.set_member(:'m_id');
insert into made select 'member talk', api.open_direct(actors.actor_of(:'n_id'));
insert into made select 'member message', api.send((select id from made where what = 'member talk'), 'Hi');
select tests.reset_role();

create function pg_temp.there() returns text
language sql as $$
  select string_agg(m.what, ', ' order by m.what) from made m
  where exists (select from content.posts p where p.post_id = m.id)
    or exists (select from content.comments c where c.comment_id = m.id)
    or exists (select from messaging.messages x where x.message_id = m.id) $$;
create function pg_temp.tidy() returns integer
language plpgsql as $$
declare
  n integer;
begin
  perform tests.set_service();
  n := api.robots_tidy();
  perform tests.reset_role();
  return n;
end $$;

select is(pg_temp.tidy(), 0, 'what a robot just wrote is left alone');
update content.posts p set created_at = now() - interval '21 hours'
  + case when p.post_id = (select id from made where what = 'left') then interval '1 minute' else '0' end;
update content.comments set created_at = now() - interval '21 hours';
update messaging.messages set created_at = now() - interval '21 hours'
where message_id <> (select id from made where what = 'message');
select is(pg_temp.tidy(), 3, 'after 20 hours it goes: a message, a comment and a post');
select is(pg_temp.there(),
  'member comment, member message, member post, message, stays',
  'and nothing of a member''s, nor the post that stays');

-- Even a robot's message stays where a member is.
insert into messaging.participants (conversation_id, actor_id)
select id, actors.actor_of(:'m_id') from made where what = 'talk';
update messaging.messages set created_at = now() - interval '21 hours';
select is(pg_temp.tidy(), 0, 'nor where a member could be reading');

select throws_ok(
  format('select tests.set_member(%L); select api.robots_tidy()', :'m_id'), '42501', null,
  'a member can''t clear anything');
select tests.reset_role();
select tests.set_member(:'m_id');
select throws_ok('select ops.robots_try(array[''post''])', '42501', null, 'or ask for a run');
select tests.reset_role();
select is(ops.robots_every(0), 0, 'switched off');
select is(pg_temp.result('job_robot_post'), 'skip:not_recorded', 'no alert is left');

select * from finish();
rollback;

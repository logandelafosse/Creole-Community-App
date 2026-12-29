-- 0157 ops: the robots try the app every 15 minutes (monitoring plan, part 4 of 8).
--
-- Cron calls the robot-check function. The reading robot signs in and loads Home, then
-- blocks the writing robot, checks that neither sees the other, and takes the block back.
-- Each story records its own run (robot-sign-in, robot-home, robot-block), so its check
-- fails after two failed runs in a row and health-watch says which story broke. A block
-- that hides nothing also fails robot-leak, at once.
--
-- * Off until ops.robots_every(15), on each project by itself. That also starts watching the
--   four checks. A larger number slows the robots down, and 0 turns them off.
-- * api.robots() is what the function needs to know. It also accepts new community rules
--   for the robots, or the first change to the rules would stop them like any member.

insert into kernel.config (key, value) values ('ops.robot_minutes', '0')
on conflict (key) do nothing;

insert into ops.expectations
  (key, kind, subject, cron_job, watched, warn_after, fail_after, fail_count, level, owner, runbook)
values
  -- Only the first story has a time limit: when it fails, the others aren't tried.
  ('job_robot_sign_in', 'job', 'robot-sign-in', 'kv-robot-check', false,
   '35 minutes', '50 minutes', 2, 'ticket', 'logan', 'docs/runbook/robot-check.md'),
  ('job_robot_home', 'job', 'robot-home', null, false,
   null, null, 2, 'ticket', 'logan', 'docs/runbook/robot-check.md'),
  ('job_robot_block', 'job', 'robot-block', null, false,
   null, null, 2, 'ticket', 'logan', 'docs/runbook/robot-check.md'),
  ('job_robot_leak', 'job', 'robot-leak', null, false,
   null, null, 1, 'page', 'logan', 'docs/runbook/robot-check.md');

-- How often the robots try, 5 minutes to a day; 0 is off: `select ops.robots_every(15);`
create function ops.robots_every(minutes integer)
returns integer
language plpgsql
set search_path = ''
as $$
begin
  if minutes is null or not (minutes = 0 or minutes between 5 and 1440) then
    raise exception 'kv:invalid';
  end if;
  update kernel.config c set value = to_jsonb(minutes) where c.key = 'ops.robot_minutes';
  -- Switched on, the checks start afresh: a failure from before the break would alert again
  -- at once, and a run from before it would look late.
  if minutes > 0 then
    delete from kernel.job_runs r using ops.expectations e
    where e.key like 'job\_robot\_%' and not e.watched and r.job = e.subject;
    update ops.expectations e set warn_after = make_interval(mins => 2 * minutes + 5),
      fail_after = make_interval(mins => 3 * minutes + 5)
    where e.key = 'job_robot_sign_in';
  end if;
  update ops.expectations e set watched = minutes > 0, created_at = now()
  where e.key like 'job\_robot\_%' and e.watched <> (minutes > 0);
  return minutes;
end
$$;

-- Cron asks every 5 minutes. A try is due when the last is old enough, and right after a
-- story's first failure: a slow pace must not make the second one, which alerts, wait.
create function ops.robot_due()
returns boolean
language sql
stable
set search_path = ''
as $$
  select v.every > 0 and (
    not exists (
      select from kernel.job_runs r
      where r.job = 'robot-sign-in' and r.started_at > now() - make_interval(mins => v.every - 2))
    or exists (
      select from ops.expectations e, ops.run_check(e) c
      where e.key like 'job\_robot\_%' and c.status = 'warn' and c.detail = 'failed_runs'))
  from kernel.config_int('ops.robot_minutes', 0) v (every)
$$;

-- {enabled, group_id, post_id, home_has_posts, robots: {writer: {account_id, actor_id}, ...}}.
-- robots is null until they are enrolled. post_id is the writer's first post in their group,
-- which stays there for the block check. home_has_posts: someone who isn't a robot has posted
-- to everyone, so an empty Home is a failure.
create function ops.robots()
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  the_group uuid;
begin
  if kernel.config_int('ops.robot_minutes', 0) = 0 then
    return jsonb_build_object('enabled', false);
  end if;
  insert into identity.rules_acceptances (account_id, version)
  select r.account_id, v.version
  from identity.robots r, (select identity.current_rules_version()) v (version)
  where v.version is not null
  on conflict do nothing;
  select m.group_id into the_group from groups.memberships m
  join identity.robots r on r.job = 'keeper' and m.actor_id = actors.actor_of(r.account_id)
  where m.role = 'owner' and groups.is_robots(m.group_id);
  return jsonb_build_object(
    'enabled', true,
    'robots', (
      select jsonb_object_agg(r.job, jsonb_build_object(
        'account_id', r.account_id, 'actor_id', actors.actor_of(r.account_id)))
      from identity.robots r),
    'group_id', the_group,
    'post_id', (
      select p.post_id from content.posts p
      join identity.robots r on r.job = 'writer' and p.account_id = r.account_id
      where p.group_id = the_group and p.deleted_at is null
      order by p.created_at, p.post_id limit 1),
    'home_has_posts', exists (
      -- Not content.visible_to(): if that hid everything, Home would be empty and look right.
      select from content.posts p
      join actors.actors a on a.actor_id = p.author_actor_id and a.status = 'active'
      where p.state = 'published' and p.in_feed and p.group_id is null
        and not moderation.is_hidden('post', p.post_id)
        and not actors.hidden_robot(null, p.author_actor_id)));
end
$$;

create function ops.robot_check_tick()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  base_url text;
  secret text;
begin
  if not ops.robot_due() or to_regclass('vault.decrypted_secrets') is null or not exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'net' and p.proname = 'http_post'
  ) then
    return null;
  end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into base_url using 'kv_functions_url';
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into secret using 'kv_cron_secret';
  if base_url is null or secret is null then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base_url, '/') || '/robot-check',
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
    timeout_milliseconds := 150000
  );
end
$$;

-- Two minutes before health-watch, so that it reads this run and not the last one.
do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-robot-check', '3-58/5 * * * *', 'select ops.robot_check_tick()');
  end if;
end
$$;

revoke execute on function
  ops.robots_every(integer), ops.robot_due(), ops.robots(), ops.robot_check_tick()
from public, anon, authenticated, service_role;

create function api.robots()
returns jsonb
language sql
security definer
set search_path = ''
as $$ select ops.robots() $$;
revoke execute on function api.robots() from public, anon, authenticated;
grant execute on function api.robots() to service_role;

-- 0161 ops: the robots also post, send a photo, comment and message (monitoring plan, part 5 of 8).
--
-- * Once a day, with a run that was due anyway, and again 5 minutes after a story's first
--   failure. New posts are few on purpose: each is real work for the server.
-- * Right after an update, whoever put it there names what it touched:
--   ops.robots_try(array['post', 'comment']). The three quick stories always go first.
-- * api.robots_tidy() removes what the robots wrote over 20 hours ago, but the one post that
--   stays. They delete their own posts and comments at once; nobody can delete a message.
-- * A story that stops being tried is heard too, not only one that fails.
--
-- Robots write only to each other, in their own group, where no member can look (0154).

insert into ops.expectations
  (key, kind, subject, cron_job, watched, warn_after, fail_after, fail_count, level, owner, runbook)
select 'job_robot_' || s, 'job', 'robot-' || s, null, false, '26 hours', '50 hours', 2,
  'ticket', 'logan', 'docs/runbook/robot-check.md'
from unnest(array['post', 'photo', 'comment', 'message']) s;

-- As 0158 left it, and with a limit for the other quick stories. It is longer than the one for
-- signing in, because they aren't tried while that fails, and that has its own alert.
create or replace function ops.robots_every(minutes integer)
returns integer
language plpgsql
set search_path = ''
as $$
begin
  if minutes is null or not (minutes = 0 or minutes between 5 and 1440) then
    raise exception 'kv:invalid';
  end if;
  update kernel.config c set value = to_jsonb(minutes) where c.key = 'ops.robot_minutes';
  -- Switched on, the checks start afresh: what is from before the break would alert at once.
  if minutes > 0 then
    delete from kernel.job_runs r using ops.expectations e
    where e.key like 'job\_robot\_%' and not e.watched and r.job = e.subject;
    update ops.expectations e set warn_after = make_interval(mins => 2 * minutes + v.more),
      fail_after = make_interval(mins => 3 * minutes + v.more)
    from (values ('job_robot_sign_in', 5), ('job_robot_home', 125), ('job_robot_block', 125),
      ('job_robot_leak', 125)) v (key, more)
    where e.key = v.key;
  end if;
  update ops.expectations e set watched = minutes > 0, created_at = now()
  where e.key like 'job\_robot\_%' and e.watched <> (minutes > 0);
  return minutes;
end
$$;

-- What this run should try, or null when none is due.
create function ops.robot_stories_due()
returns text[]
language sql
stable
set search_path = ''
as $$
  select case when ops.robot_due() then array['sign_in', 'home', 'block'] || array(
    select substr(e.key, length('job_robot_') + 1)
    from ops.expectations e, ops.run_check(e) c
    where e.key in ('job_robot_post', 'job_robot_photo', 'job_robot_comment', 'job_robot_message')
      and ((c.status = 'warn' and c.detail = 'failed_runs')
        -- A run that was cut off gets one more try, like one that failed.
        or 2 > (select count(*) + count(*) filter (where r.status <> 'running'
                                                   or r.started_at > now() - interval '4 minutes')
          from kernel.job_runs r
          where r.job = e.subject and r.started_at > now() - interval '23 hours 58 minutes'))
    order by e.key) end
$$;

-- Asks the function to try these stories now: for cron, the ones that are due. Gives the
-- request's number, or null when none is due or the functions have no address yet.
drop function ops.robot_check_tick();
create function ops.robot_check_tick(stories text[] default ops.robot_stories_due())
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  base_url text;
  secret text;
begin
  if stories is null or to_regclass('vault.decrypted_secrets') is null or not exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'net' and p.proname = 'http_post'
  ) then
    return null;
  end if;
  execute $q$ select max(decrypted_secret) filter (where name = 'kv_functions_url'),
    max(decrypted_secret) filter (where name = 'kv_cron_secret')
    from vault.decrypted_secrets $q$ into base_url, secret;
  if base_url is null or secret is null then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base_url, '/') || '/robot-check',
    body := jsonb_build_object('stories', stories),
    headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
    timeout_milliseconds := 150000
  );
end
$$;

-- After an update: `select ops.robots_try(array['post', 'comment']);`
create function ops.robots_try(stories text[])
returns bigint
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(cardinality(stories), 0) = 0 or exists (
    select from unnest(stories) s where s is null or not exists (
      select from ops.expectations e
      where e.key = 'job_robot_' || s and e.watched and s <> 'leak')) then
    raise exception 'kv:invalid' using detail =
      'Name stories that the robots try, such as post, and turn the robots on first.';
  end if;
  return ops.robot_check_tick(array(
    select s from unnest(array['sign_in', 'home', 'block'] || stories) with ordinality u (s, n)
    group by s order by min(n)));
end
$$;

-- What broke before it could be cleared up, and messages. Only what a robot wrote where only
-- robots are. The post that stays is their group's oldest, as in ops.robots().
create function ops.robots_tidy()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  old constant timestamptz := now() - interval '20 hours';
  stays constant uuid := (ops.robots() ->> 'post_id')::uuid;
  removed integer;
  total integer := 0;
begin
  delete from messaging.messages m
  where m.created_at < old
    and exists (select from identity.robots r where m.sender_actor_id = actors.actor_of(r.account_id))
    and not exists (
      select from messaging.participants p join actors.actors a on a.actor_id = p.actor_id
      where p.conversation_id = m.conversation_id and not identity.is_robot(a.account_id));
  get diagnostics removed = row_count;
  total := total + removed;

  delete from content.comments c using content.posts p
  where p.post_id = c.post_id and groups.is_robots(p.group_id) and c.created_at < old
    and identity.is_robot(c.account_id);
  get diagnostics removed = row_count;
  total := total + removed;

  delete from content.posts p
  where groups.is_robots(p.group_id) and p.created_at < old and identity.is_robot(p.account_id)
    and p.post_id is distinct from stays;
  get diagnostics removed = row_count;
  return total + removed;
end
$$;

create function api.robots_tidy()
returns integer
language sql
security definer
set search_path = ''
as $$ select ops.robots_tidy() $$;

revoke execute on function api.robots_tidy() from public, anon, authenticated;
grant execute on function api.robots_tidy() to service_role;
revoke execute on function ops.robot_stories_due(), ops.robot_check_tick(text[]),
  ops.robots_try(text[]), ops.robots_tidy() from public, anon, authenticated;

-- Where the robots are on already, the new checks start now.
select ops.robots_every(c.value::integer) from kernel.config c
where c.key = 'ops.robot_minutes' and c.value::integer > 0;

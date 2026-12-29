-- 0163 ops: the robots also ask to join their group, go to an event and report a post
-- (monitoring plan, part 6 of 8). Once a day, like the four of 0161.
--
-- * join_group: the reader leaves the robots' group and asks to come back, and the keeper lets it in.
--   If that breaks halfway, ops.robots() puts it back before the next run.
-- * going: the writer makes an event for the group, the reader says that it goes, and the
--   writer cancels it. The next day's clearing removes it.
-- * report: the reader reports a post of the writer's, and the keeper finds the report and
--   hides the post. No moderator meets it (0155).

insert into ops.expectations
  (key, kind, subject, cron_job, watched, warn_after, fail_after, fail_count, level, owner, runbook)
select 'job_robot_' || s, 'job', 'robot-' || replace(s, '_', '-'), null, kernel.config_int('ops.robot_minutes', 0) > 0,
  '26 hours', '50 hours', 2, 'ticket', 'logan', 'docs/runbook/robot-check.md'
from unnest(array['join_group', 'going', 'report']) s;

-- As 0158 left it, and who left the group is back in it. An event's post is never the one that stays.
create or replace function ops.robots()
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
  -- One that left to try joining and never got back in: without it, every other story breaks.
  insert into groups.memberships (group_id, actor_id, role)
  select the_group, actors.actor_of(r.account_id), 'member' from identity.robots r
  where the_group is not null and r.job <> 'keeper'
    and actors.actor_of(r.account_id) is not null
  on conflict do nothing;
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
      where p.group_id = the_group and p.deleted_at is null and p.subject_type is null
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

-- As 0161 left it, for every story but the quick ones.
create or replace function ops.robot_stories_due()
returns text[]
language sql
stable
set search_path = ''
as $$
  select case when ops.robot_due() then array['sign_in', 'home', 'block'] || array(
    select substr(e.key, length('job_robot_') + 1)
    from ops.expectations e, ops.run_check(e) c
    where e.key like 'job\_robot\_%' and e.key not in
        ('job_robot_sign_in', 'job_robot_home', 'job_robot_block', 'job_robot_leak')
      and ((c.status = 'warn' and c.detail = 'failed_runs')
        -- A run that was cut off gets one more try, like one that failed.
        or 2 > (select count(*) + count(*) filter (where r.status <> 'running'
                                                   or r.started_at > now() - interval '4 minutes')
          from kernel.job_runs r
          where r.job = e.subject and r.started_at > now() - interval '23 hours 58 minutes'))
    order by e.key) end
$$;

-- As 0161 left it, with events and reports, and what moderation kept about what is gone.
create or replace function ops.robots_tidy()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  old constant timestamptz := now() - interval '20 hours';
  stays constant uuid := (ops.robots() ->> 'post_id')::uuid;
  removed integer;
  gone uuid[];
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

  with d as (
    delete from content.comments c using content.posts p
    where p.post_id = c.post_id and groups.is_robots(p.group_id) and c.created_at < old
      and identity.is_robot(c.account_id)
    returning c.comment_id)
  select coalesce(array_agg(d.comment_id), '{}') into gone from d;
  perform moderation.forget_subjects('comment', gone);
  total := total + cardinality(gone);

  delete from events.events e
  where groups.is_robots(e.group_id) and e.created_at < old and identity.is_robot(e.account_id);
  get diagnostics removed = row_count;
  total := total + removed;

  -- A report that nobody got to decide. A decided one stays, as everyone's do.
  delete from moderation.cases c
  where c.robot and c.state = 'open' and c.opened_at < old
    and not exists (select from moderation.actions a where a.case_id = c.case_id);
  get diagnostics removed = row_count;
  total := total + removed;

  with d as (
    delete from content.posts p
    where groups.is_robots(p.group_id) and p.created_at < old and identity.is_robot(p.account_id)
      and p.post_id is distinct from stays
    returning p.post_id)
  select coalesce(array_agg(d.post_id), '{}') into gone from d;
  perform moderation.forget_subjects('post', gone);
  return total + cardinality(gone);
end
$$;

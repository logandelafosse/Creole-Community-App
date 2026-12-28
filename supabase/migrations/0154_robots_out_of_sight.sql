-- 0154 robots: three accounts of our own that try the app on a real server, seen by nobody.
--
-- The robot member (monitoring plan, "The robot member") signs in, posts, blocks and reports
-- like a member, so that we hear when one of those stops working. This migration adds the
-- list of robot accounts and the one rule that keeps them out of sight. The function that
-- runs them comes later; until then no robot exists.
--
-- * identity.robots lists them, one per job. Only the server writes it, through
--   api.enroll_robots(), and only for accounts that have not got past the first sign-up
--   step. So a real member can never be turned into a robot, and so be hidden.
-- * The rule: whoever is not a robot never meets one. actors.hidden_robot(viewer, actor)
--   says so, and the graph functions every list and every read already ask
--   (hidden_between, blocked_between, hides) now ask it too. Staff are not an exception:
--   a robot shows to no moderator or admin.
-- * Between a robot and a member it works like a block, both ways, for profiles, follows
--   and messages. A robot does see members' posts, because "Home loads" is one of the
--   things it checks.
-- * What those functions don't cover: the groups list and a group's page
--   (groups.hidden_from), the review queue and the action log, and the weekly report.

create table identity.robots (
  account_id uuid primary key references identity.accounts (account_id) on delete cascade,
  -- writer: posts, comments, sends messages. reader: reads, blocks, reports.
  -- keeper: owns their group and decides the report.
  job text not null unique check (job in ('writer', 'reader', 'keeper')),
  created_at timestamptz not null default now()
);
alter table identity.robots enable row level security;
revoke all on identity.robots from public, anon, authenticated;
grant select on identity.robots to service_role;

create function identity.is_robot(account uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$ select exists (select from identity.robots r where r.account_id = is_robot.account) $$;

-- `actor` is a robot and `viewer` is not (a visitor and a page are not).
create function actors.hidden_robot(viewer uuid, actor uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
      select from identity.robots r
      join actors.actors a on a.account_id = r.account_id
      where a.actor_id = hidden_robot.actor)
    and not exists (
      select from identity.robots r
      join actors.actors a on a.account_id = r.account_id
      where a.actor_id = hidden_robot.viewer)
$$;

revoke execute on function identity.is_robot(uuid), actors.hidden_robot(uuid, uuid)
from public, anon, authenticated;

-- Members ---------------------------------------------------------------------------------------

create or replace function graph.hidden_between(viewer uuid, actor uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select graph.may_ask_about(hidden_between.viewer)
    and (
      exists (
        select from graph.blocks k
        where (k.blocker_actor_id = hidden_between.viewer
               and k.blocked_actor_id = hidden_between.actor)
           or (k.blocker_actor_id = hidden_between.actor
               and k.blocked_actor_id = hidden_between.viewer)
      )
      or exists (
        select from graph.mutes m
        where m.muter_actor_id = hidden_between.viewer and m.muted_actor_id = hidden_between.actor
      )
      or actors.hidden_robot(hidden_between.viewer, hidden_between.actor)
    )
$$;

create or replace function graph.blocked_between(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (graph.may_ask_about(blocked_between.a) or graph.may_ask_about(blocked_between.b))
    and (
      exists (
        select from graph.blocks k
        where (k.blocker_actor_id = blocked_between.a and k.blocked_actor_id = blocked_between.b)
           or (k.blocker_actor_id = blocked_between.b and k.blocked_actor_id = blocked_between.a)
      )
      or actors.hidden_robot(blocked_between.a, blocked_between.b)
      or actors.hidden_robot(blocked_between.b, blocked_between.a)
    )
$$;

-- What staff and organizers can't see past: their own block or mute, and a robot.
create or replace function graph.hides(viewer uuid, actor uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select from graph.blocks k
                 where k.blocker_actor_id = hides.viewer and k.blocked_actor_id = hides.actor)
      or exists (select from graph.mutes m
                 where m.muter_actor_id = hides.viewer and m.muted_actor_id = hides.actor)
      or actors.hidden_robot(hides.viewer, hides.actor)
$$;

create or replace function graph.follow(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me(follow.account);
  added integer;
begin
  perform moderation.require(moderation.admit('follow'));
  perform graph.require_other(me, follow.actor);
  if graph.blocked_between(me, follow.actor) then
    raise exception 'kv:not_found';
  end if;

  insert into graph.follows (follower_actor_id, followee_actor_id)
  values (me, follow.actor)
  on conflict do nothing;
  get diagnostics added = row_count;

  if added > 0 then
    perform kernel.emit('follow.created', jsonb_build_object(
      'follower_actor_id', me,
      'followee_actor_id', follow.actor,
      'recipient_actor_ids', jsonb_build_array(follow.actor)));
  end if;
end
$$;

-- Groups ----------------------------------------------------------------------------------------

-- The robots' own group, for whoever is not a robot.
create function groups.hidden_from(viewer uuid, "group" uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select from groups.memberships m
    where m.group_id = hidden_from."group" and m.role = 'owner'
      and actors.hidden_robot(hidden_from.viewer, m.actor_id))
$$;
revoke execute on function groups.hidden_from(uuid, uuid) from public, anon, authenticated;

create or replace function groups.search_groups(account uuid, search text default null, cursor_name text default null, cursor_id uuid default null, page_size integer default 30)
returns table(group_id uuid, name text, description text, photo_media_id uuid, visibility text, join_policy text, member_count integer, my_role text)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := groups.me(search_groups.account);
  term text := kernel.normalize(search_groups.search);
  pattern text := '%' || replace(replace(replace(term, '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  if search_groups.page_size is null or search_groups.page_size not between 1 and 100
     or (search_groups.cursor_name is null) <> (search_groups.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;

  return query
  select g.group_id, g.name, g.description, g.photo_media_id, g.visibility, g.join_policy,
         (select count(*)::integer
          from groups.memberships m
          join actors.actors a on a.actor_id = m.actor_id
          where m.group_id = g.group_id and a.status = 'active'),
         (select m.role from groups.memberships m
          where m.group_id = g.group_id and m.actor_id = me)
  from groups.groups g
  where g.state = 'active'
    and not groups.hidden_from(me, g.group_id)
    and (term is null
         or kernel.normalize(g.name) like pattern
         or kernel.normalize(g.description) like pattern)
    and (search_groups.cursor_name is null
         or (kernel.normalize(g.name), g.group_id)
            > (kernel.normalize(search_groups.cursor_name), search_groups.cursor_id))
  order by kernel.normalize(g.name), g.group_id
  limit search_groups.page_size;
end
$$;

create or replace function groups.get_group(account uuid, "group" uuid)
returns table(group_id uuid, name text, description text, photo_media_id uuid, visibility text, join_policy text, member_count integer, my_role text, requested boolean, may_post boolean)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := groups.me(get_group.account);
begin
  return query
  select g.group_id, g.name, g.description, g.photo_media_id, g.visibility, g.join_policy,
         (select count(*)::integer
          from groups.memberships m
          join actors.actors a on a.actor_id = m.actor_id
          where m.group_id = g.group_id and a.status = 'active'),
         (select m.role from groups.memberships m
          where m.group_id = g.group_id and m.actor_id = me),
         exists (select from groups.join_requests r
                 where r.group_id = g.group_id and r.actor_id = me and r.state = 'pending'),
         groups.can_post(get_group.account, g.group_id)
  from groups.groups g
  where g.group_id = get_group."group" and g.state = 'active'
    and not groups.hidden_from(me, g.group_id);
end
$$;

create or replace function groups.group_view(account uuid, "group" uuid)
returns table(group_id uuid, name text, description text, photo_media_id uuid, visibility text, join_policy text, member_count integer, my_role text, requested boolean, may_read boolean, may_post boolean, may_join boolean, may_leave boolean, may_see_members boolean)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := groups.me(group_view.account);
begin
  return query
  select g.group_id, g.name, g.description, g.photo_media_id, g.visibility,
         case when groups.was_removed(g.group_id, me) then 'approval' else g.join_policy end,
         groups.member_count(g.group_id), s.role, s.requested,
         groups.can_view(group_view.account, g.group_id),
         groups.can_post(group_view.account, g.group_id),
         s.role is null and not s.requested,
         s.role is not null and s.role <> 'owner',
         s.role is not null
  from groups.groups g
  cross join lateral (
    select (select m.role from groups.memberships m
            where m.group_id = g.group_id and m.actor_id = me) as role,
           exists (select from groups.join_requests r
                   where r.group_id = g.group_id and r.actor_id = me
                     and r.state = 'pending') as requested
  ) s
  where g.group_id = group_view."group" and g.state = 'active'
    and not groups.hidden_from(me, g.group_id);
end
$$;

create or replace function groups.join(account uuid, "group" uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  me uuid := groups.me("join".account);
  target groups.groups;
  request uuid;
begin
  perform moderation.require(moderation.admit('join_group'));

  select * into target
  from groups.groups g
  where g.group_id = "join"."group" and g.state = 'active';
  if not found or groups.hidden_from(me, target.group_id) then
    raise exception 'kv:not_found';
  end if;

  if exists (
    select from groups.memberships m where m.group_id = target.group_id and m.actor_id = me
  ) then
    return 'joined';
  end if;

  if target.join_policy = 'open' and not groups.was_removed(target.group_id, me) then
    insert into groups.memberships (group_id, actor_id, role)
    values (target.group_id, me, 'member')
    on conflict do nothing;
    return 'joined';
  end if;

  insert into groups.join_requests (group_id, actor_id)
  values (target.group_id, me)
  on conflict (group_id, actor_id) where state = 'pending' do nothing
  returning request_id into request;

  if request is not null then
    perform kernel.emit('group.join_requested', jsonb_build_object(
      'request_id', request,
      'group_id', target.group_id,
      'actor_id', me,
      'recipient_actor_ids', (
        select coalesce(jsonb_agg(m.actor_id order by m.actor_id), '[]'::jsonb)
        from groups.memberships m
        join actors.actors a on a.actor_id = m.actor_id
        where m.group_id = target.group_id and m.role in ('organizer', 'owner')
          and a.status = 'active')));
  end if;
  return 'requested';
end
$$;

-- Moderation ------------------------------------------------------------------------------------

create or replace function moderation.list_queue(account uuid, scope_kind text, scope_id uuid, cursor text default null)
returns table(case_id uuid, subject_type text, subject_id uuid, opened_at timestamptz, wait_seconds integer, report_count integer, reasons text[], next_cursor text)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  page_size constant integer := 30;
  after_at timestamptz;
  after_id uuid;
  ids uuid[];
  more boolean;
begin
  perform identity.require_participant(list_queue.account);
  if not exists (select from moderation.scopes s where s.kind = list_queue.scope_kind)
     or (list_queue.scope_kind = 'global') <> (list_queue.scope_id is null) then
    raise exception 'kv:invalid';
  end if;
  if not moderation.has_authority(list_queue.account, list_queue.scope_kind, list_queue.scope_id) then
    raise exception 'kv:forbidden';
  end if;
  if list_queue.cursor is not null then
    select x.name_key::timestamptz, x.id into after_at, after_id
    from actors.decode_cursor(list_queue.cursor) x;
  end if;

  ids := array(
    select c.case_id from moderation.cases c
    where c.state = 'open'
      -- K89: the global queue holds every scope's cases.
      and (list_queue.scope_kind = 'global'
           or (c.scope_kind = list_queue.scope_kind and c.scope_id = list_queue.scope_id))
      and (after_id is null or (c.opened_at, c.case_id) > (after_at, after_id))
      -- #171: get_case and act refuse a subject the caller owns, so the queue omits it.
      and not moderation.is_own_subject(list_queue.account, c.subject_type, c.subject_id)
      -- Cases about a robot are for the robot that keeps their group.
      and (identity.is_robot(list_queue.account)
           or not identity.is_robot(moderation.subject_owner(c.subject_type, c.subject_id)))
    order by c.opened_at, c.case_id
    limit page_size + 1);
  more := cardinality(ids) > page_size;
  ids := ids[1:page_size];

  return query
  select c.case_id, c.subject_type, c.subject_id, c.opened_at,
         extract(epoch from now() - c.opened_at)::integer,
         (select count(*)::integer from moderation.reports r where r.case_id = c.case_id),
         array(select distinct r.reason from moderation.reports r
               where r.case_id = c.case_id order by r.reason),
         case when more and u.ord = page_size
           then actors.encode_cursor(c.opened_at::text, c.case_id) end
  from unnest(ids) with ordinality u (case_id, ord)
  join moderation.cases c on c.case_id = u.case_id
  order by u.ord;
exception
  when invalid_datetime_format or datetime_field_overflow then
    raise exception 'kv:invalid';
end
$$;

create or replace function moderation.may_open_case(account uuid, c moderation.cases)
returns boolean
language sql
stable
set search_path = ''
as $$
  select moderation.has_authority(may_open_case.account, c.scope_kind, c.scope_id)
    and not moderation.is_own_subject(may_open_case.account, c.subject_type, c.subject_id)
    and (identity.is_robot(may_open_case.account)
         or not identity.is_robot(moderation.subject_owner(c.subject_type, c.subject_id)))
$$;

create or replace function moderation.list_actions(account uuid, filter jsonb, cursor text default null)
returns table(action_id bigint, action text, scope_kind text, scope_id uuid, subject_type text, subject_id uuid, subject_account_id uuid, subject_name text, by_account_id uuid, by_name text, case_id uuid, note text, created_at timestamptz, next_cursor text, undo text, suspended_until timestamptz)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  page_size constant integer := 30;
  f jsonb := coalesce(list_actions.filter, '{}');
  f_kind text;
  f_scope uuid;
  f_by uuid;
  f_subject uuid;
  before bigint;
  ids bigint[];
  more boolean;
begin
  perform identity.require_participant(list_actions.account);
  if not identity.has_role(list_actions.account, 'admin') then
    raise exception 'kv:forbidden';
  end if;
  if jsonb_typeof(f) <> 'object' or exists (
       select from jsonb_object_keys(f) k
       where k <> all (array['scope_kind', 'scope_id', 'by_account', 'subject_account']))
     or (list_actions.cursor is not null and list_actions.cursor !~ '^[0-9]{1,18}$') then
    raise exception 'kv:invalid';
  end if;
  f_kind := f ->> 'scope_kind';
  f_scope := (f ->> 'scope_id')::uuid;
  f_by := (f ->> 'by_account')::uuid;
  f_subject := (f ->> 'subject_account')::uuid;
  before := list_actions.cursor::bigint;

  ids := array(
    select a.action_id from moderation.actions a
    where (f_kind is null or a.scope_kind = f_kind)
      and (f_scope is null or a.scope_id = f_scope)
      and (f_by is null or a.actor_account_id = f_by)
      and (f_subject is null or a.subject_account_id = f_subject)
      and (before is null or a.action_id < before)
      and not identity.is_robot(a.actor_account_id)
      and not identity.is_robot(a.subject_account_id)
    order by a.action_id desc
    limit page_size + 1);
  more := cardinality(ids) > page_size;
  ids := ids[1:page_size];

  return query
  select a.action_id, a.action, a.scope_kind, a.scope_id, a.subject_type, a.subject_id,
         a.subject_account_id,
         coalesce(
           (select m.display_name from actors.member_profiles m
            where m.actor_id = actors.actor_of(a.subject_account_id)),
           (select p.name from actors.pages p
            where a.subject_type = 'profile' and p.actor_id = a.subject_id)),
         a.actor_account_id,
         (select m.display_name from actors.member_profiles m
          where m.actor_id = actors.actor_of(a.actor_account_id)),
         a.case_id, a.note, a.created_at,
         case when more and u.ord = page_size then a.action_id::text end,
         x.undo,
         case when x.undo = 'end_suspension' then (
           select max(s.until) from moderation.sanctions s
           where s.account_id = a.subject_account_id and s.kind = 'suspension') end
  from unnest(ids) with ordinality u (action_id, ord)
  join moderation.actions a on a.action_id = u.action_id
  cross join lateral (select moderation.undo_of(a)) x (undo)
  order by u.ord;
exception
  when invalid_text_representation then
    raise exception 'kv:invalid';
end
$$;

-- The weekly report counts members ------------------------------------------------------------

create or replace function ops.weekly_report(week_of date default null)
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
     where ad.day >= w.day0 and ad.day < w.day0 + 7
       and not identity.is_robot(ad.account_id)), null::bigint
  from w
  union all
  select 'new_members', w.day0,
    (select count(*) from identity.accounts ac
     where ac.created_at >= w.t0 and ac.created_at < w.t1
       and ac.access_state in ('active', 'suspended')
       and not identity.is_robot(ac.account_id)), null::bigint
  from w
  union all
  select 'member_posts', w.day0,
    (select count(*) from content.posts po
     where po.created_at >= w.t0 and po.created_at < w.t1
       and po.account_id is not null and po.subject_type is null and po.state <> 'deleted'
       and not identity.is_robot(po.account_id)
       and po.content_language = 'lou'),
    (select count(*) from content.posts po
     where po.created_at >= w.t0 and po.created_at < w.t1
       and po.account_id is not null and po.subject_type is null and po.state <> 'deleted'
       and not identity.is_robot(po.account_id))
  from w
  union all
  select 'cases_closed_within_24h', w.day0,
    (select count(*) from moderation.cases ca
     where ca.opened_at >= w.t0 and ca.opened_at < w.t1
       and not identity.is_robot(moderation.subject_owner(ca.subject_type, ca.subject_id))
       and ca.closed_at is not null and ca.closed_at <= ca.opened_at + interval '24 hours'),
    (select count(*) from moderation.cases ca
     where ca.opened_at >= w.t0 and ca.opened_at < w.t1
       and not identity.is_robot(moderation.subject_owner(ca.subject_type, ca.subject_id)))
  from w;
end;

-- Setting them up -------------------------------------------------------------------------------

-- Makes three new accounts the robots, takes them through sign-up, and makes their group.
-- Returns the group. Running it again with the same accounts changes nothing.
create function ops.enroll_robots(writer uuid, reader uuid, keeper uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  robot record;
  state text;
  the_group uuid;
begin
  -- One at a time: two calls at once would make two groups.
  perform pg_advisory_xact_lock(hashtext('ops.enroll_robots'));
  if (select count(*) from identity.robots) > 0 then
    if (select count(*) from identity.robots r
        join (values (writer, 'writer'), (reader, 'reader'), (keeper, 'keeper')) v (account, job)
          on v.account = r.account_id and v.job = r.job) <> 3 then
      raise exception 'kv:robots_exist';
    end if;
    select m.group_id into the_group from groups.memberships m
    where m.actor_id = actors.actor_of(enroll_robots.keeper) and m.role = 'owner';
    return the_group;
  end if;

  for robot in
    select v.account, v.job from (values
      (writer, 'writer'), (reader, 'reader'), (keeper, 'keeper')) v (account, job)
  loop
    select a.access_state into state from identity.accounts a
    where a.account_id = robot.account for update;
    -- Never someone who has begun to sign up.
    if state is distinct from 'pending_age' then
      raise exception 'kv:not_a_new_account';
    end if;
    -- On the list before it becomes active, so that it is at no moment visible.
    insert into identity.robots (account_id, job) values (robot.account, robot.job);

    state := identity.advance(robot.account, 'age_adult');
    if state = 'pending_invite' then
      perform identity.advance(robot.account, 'invite_redeemed');
    elsif state = 'pending_approval' then
      perform identity.advance(robot.account, 'approved');
    end if;
    insert into identity.rules_acceptances (account_id, version)
    select robot.account, x.version from (select identity.current_rules_version()) x (version)
    where x.version is not null;
    perform identity.advance(robot.account, 'rules_accepted');
    update actors.member_profiles p
    set display_name = 'Robot ' || robot.job, setup_done_at = now()
    where p.actor_id = actors.actor_of(robot.account);
  end loop;

  insert into groups.groups (name, description, visibility, join_policy)
  values ('Robots', 'Automatic checks. No member sees this group.', 'private', 'approval')
  returning group_id into the_group;
  -- The keeper first: a group is the robots' own from the moment it has an owner.
  insert into groups.memberships (group_id, actor_id, role) values
    (the_group, actors.actor_of(enroll_robots.keeper), 'owner'),
    (the_group, actors.actor_of(enroll_robots.writer), 'member'),
    (the_group, actors.actor_of(enroll_robots.reader), 'member');
  perform kernel.emit('group.created', jsonb_build_object(
    'group_id', the_group, 'actor_id', actors.actor_of(enroll_robots.keeper)));
  return the_group;
end
$$;
revoke execute on function ops.enroll_robots(uuid, uuid, uuid)
from public, anon, authenticated, service_role;

create function api.enroll_robots(writer uuid, reader uuid, keeper uuid)
returns uuid
language sql
security definer
set search_path = ''
as $$
  select ops.enroll_robots(enroll_robots.writer, enroll_robots.reader, enroll_robots.keeper)
$$;
revoke execute on function api.enroll_robots(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function api.enroll_robots(uuid, uuid, uuid) to service_role;

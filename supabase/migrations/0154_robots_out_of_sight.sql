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
-- * What those functions don't cover has its own line: the groups list and a group's page
--   (groups.hidden_from) and the staff search. Cases, the action log and the reports follow
--   in the next migration, before any robot exists.
-- * A robot leaves nothing on what isn't a robot's: it can't join or make another
--   group, go to another event or claim a page.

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
grant execute on function identity.is_robot(uuid), actors.hidden_robot(uuid, uuid) to service_role;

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

-- A block or a mute names who it is about, so it can't be the way to meet a robot.
create or replace function graph.require_known_other(me uuid, actor uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if require_known_other.actor is null or require_known_other.actor = require_known_other.me then
    raise exception 'kv:invalid';
  end if;
  if not exists (
    select from actors.actors a where a.actor_id = require_known_other.actor
  ) or actors.hidden_robot(require_known_other.me, require_known_other.actor) then
    raise exception 'kv:not_found';
  end if;
end
$$;

create or replace function api.list_staff(search text default null)
returns table(account_id uuid, actor_id uuid, name text, roles text[])
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  q text := kernel.normalize(list_staff.search);
begin
  perform identity.require_participant(identity.require_admin());
  if length(q) > 60 then
    raise exception 'kv:invalid';
  end if;
  if q is null then
    return query
    select r.account_id, a.actor_id, m.display_name, array_agg(r.role order by r.role)
    from identity.roles r
    left join actors.actors a on a.account_id = r.account_id
    left join actors.member_profiles m on m.actor_id = a.actor_id
    group by r.account_id, a.actor_id, m.display_name
    order by m.display_name nulls last, r.account_id;
  else
    return query
    select a.account_id, a.actor_id, m.display_name,
           array(select r.role from identity.roles r
                 where r.account_id = a.account_id order by r.role)
    from actors.actors a
    join actors.member_profiles m on m.actor_id = a.actor_id
    join identity.accounts x on x.account_id = a.account_id
    where a.kind = 'member' and a.status = 'active' and x.access_state = 'active'
      and strpos(kernel.normalize(m.display_name), q) > 0
      and not identity.is_robot(a.account_id)
    order by m.display_name, a.account_id
    limit 20;
  end if;
end
$$;

create or replace function actors.submit_claim(account uuid, page uuid, proof_text text, media_ids uuid[])
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  proof text := btrim(submit_claim.proof_text);
  ids uuid[] := coalesce(submit_claim.media_ids, '{}');
  new_claim uuid;
begin
  perform identity.require_participant(submit_claim.account);
  perform moderation.require(moderation.admit('claim', proof));
  if identity.is_robot(submit_claim.account) then
    raise exception 'kv:forbidden';
  end if;

  if not exists (
    select from actors.actors a
    where a.actor_id = submit_claim.page and a.kind = 'page' and a.status = 'active'
  ) or moderation.is_hidden('profile', submit_claim.page) then
    raise exception 'kv:not_found';
  end if;
  if cardinality(ids) > kernel.config_int('actors.claim_max_photos', 4) then
    raise exception 'kv:too_many_photos';
  end if;
  if coalesce(proof, '') = '' or length(proof) > 2000
     or exists (select from actors.pages p
                where p.actor_id = submit_claim.page and p.organization_type is null)
     or (select count(distinct m.media_id) from media.media m
         where m.media_id = any (ids) and m.owner_account_id = submit_claim.account
           and m.purpose = 'claim') <> cardinality(ids) then
    raise exception 'kv:invalid';
  end if;
  if exists (select from actors.pages p where p.actor_id = submit_claim.page and p.claimed)
     or exists (select from actors.page_roles r where r.page_actor_id = submit_claim.page)
     or exists (select from actors.claims c
                where c.page_actor_id = submit_claim.page
                  and c.account_id = submit_claim.account and c.state = 'pending') then
    raise exception 'kv:conflict';
  end if;

  insert into actors.claims (page_actor_id, account_id, proof_text, proof_media_ids)
  values (submit_claim.page, submit_claim.account, proof, ids)
  returning claim_id into new_claim;

  perform kernel.emit('claim.submitted', jsonb_build_object(
    'claim_id', new_claim,
    'page_id', submit_claim.page,
    'recipients', coalesce((
      select jsonb_agg(distinct jsonb_build_object('account', r.account_id, 'role', 'moderator'))
      from identity.roles r
      where r.role in ('moderator', 'admin') and r.account_id <> submit_claim.account
    ), '[]'::jsonb)));
  return new_claim;
exception
  when unique_violation then
    raise exception 'kv:conflict';
end
$$;

-- A member still sees the photo of someone they blocked, to know who it is. Not a robot's.
create or replace function groups.avatar_visible(media uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select from actors.member_profiles p
    join actors.actors a on a.actor_id = p.actor_id and a.status = 'active'
    cross join (select auth.uid() as account, actors.actor_of(auth.uid()) as actor_id) me
    where p.avatar_media_id = avatar_visible.media
      and me.actor_id is not null
      and not moderation.is_hidden('profile', a.actor_id)
      and (
        not graph.blocked_between(me.actor_id, a.actor_id)
        or graph.sees_past_block(me.account, a.actor_id)
        or (graph.hides(me.actor_id, a.actor_id)
            and not actors.hidden_robot(me.actor_id, a.actor_id))
        or exists (
          select from groups.memberships mine
          join groups.groups g on g.group_id = mine.group_id and g.state = 'active'
          where mine.actor_id = me.actor_id and mine.role in ('organizer', 'owner')
            and (exists (select from groups.memberships m
                         where m.group_id = g.group_id and m.actor_id = a.actor_id)
                 or exists (select from groups.join_requests r
                            where r.group_id = g.group_id and r.actor_id = a.actor_id
                              and r.state = 'pending')))
      ))
$$;

-- Groups ----------------------------------------------------------------------------------------

-- The group made for the robots, the only one they can be in. It stays on this list when their accounts are deleted, so
-- that the group they leave behind doesn't appear.
create table groups.robot_groups (
  group_id uuid primary key references groups.groups (group_id) on delete cascade
);
alter table groups.robot_groups enable row level security;
revoke all on groups.robot_groups from public, anon, authenticated;
grant select on groups.robot_groups to service_role;

create function groups.is_robots("group" uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select from groups.robot_groups r where r.group_id = is_robots."group")
$$;

-- The robots' group, for whoever is not a robot.
create function groups.hidden_from(viewer uuid, "group" uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select groups.is_robots(hidden_from."group")
    and not exists (
      select from identity.robots r
      join actors.actors a on a.account_id = r.account_id
      where a.actor_id = hidden_from.viewer)
$$;
revoke execute on function groups.is_robots(uuid), groups.hidden_from(uuid, uuid)
from public, anon, authenticated;
grant execute on function groups.is_robots(uuid), groups.hidden_from(uuid, uuid) to service_role;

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
  -- A member doesn't meet the robots' group, and a robot joins no other.
  if not found or groups.is_robots(target.group_id) <> identity.is_robot("join".account) then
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

create or replace function groups.create_group(account uuid, name text, description text, photo uuid, visibility text, join_policy text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  clean_name text := btrim(create_group.name, E' \t\r\n');
  clean_description text := nullif(btrim(create_group.description, E' \t\r\n'), '');
  me uuid;
  why text;
  new_id uuid;
begin
  perform moderation.require(moderation.admit(
    'group', concat_ws(E'\n', clean_name, clean_description)));
  me := groups.me(create_group.account);
  if identity.is_robot(create_group.account) then
    raise exception 'kv:forbidden';
  end if;

  select c.reason into why from groups.can_create_group(create_group.account) c;
  if why is not null then
    raise exception 'kv:%', why;
  end if;

  if create_group.photo is not null and not exists (
    select from media.media m
    where m.media_id = create_group.photo and m.owner_account_id = create_group.account
      and m.purpose = 'group') then
    raise exception 'kv:invalid';
  end if;

  insert into groups.groups as g (name, description, photo_media_id, visibility, join_policy)
  values (clean_name, clean_description, create_group.photo, create_group.visibility,
          create_group.join_policy)
  returning g.group_id into new_id;

  insert into groups.memberships (group_id, actor_id, role) values (new_id, me, 'owner');

  perform kernel.emit('group.created', jsonb_build_object('group_id', new_id, 'actor_id', me));
  return new_id;
exception
  when check_violation or not_null_violation then
    raise exception 'kv:invalid';
end
$$;

-- Events ----------------------------------------------------------------------------------------

create or replace function events.set_going(account uuid, event uuid, going boolean)
returns integer
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  me uuid;
  e events.events;
begin
  perform moderation.require(moderation.admit('event'));
  if set_going.account is distinct from auth.uid() or set_going.going is null then
    raise exception 'kv:invalid';
  end if;
  me := actors.actor_of(set_going.account);
  select x.* into e from events.events x
  where x.event_id = set_going.event
    and (not set_going.going
         or exists (select from content.posts_visible p where p.post_id = x.post_id));
  -- A robot goes only to a robot's event, or it would be counted on a member's.
  if not found or actors.hidden_robot(e.organizer_actor_id, me) then
    raise exception 'kv:not_found';
  end if;

  if set_going.going then
    if e.state <> 'scheduled' or events.ends(e.starts_at, e.ends_at) < now() then
      raise exception 'kv:invalid';
    end if;
    insert into events.rsvps (event_id, actor_id) values (e.event_id, me) on conflict do nothing;
  else
    delete from events.rsvps r where r.event_id = e.event_id and r.actor_id = me;
  end if;
  if found then
    perform kernel.emit('event.going', jsonb_build_object(
      'event_id', e.event_id, 'actor_id', me, 'going', set_going.going));
  end if;
  return (select r.going_count from events.event_rows(set_going.account, array[e.event_id]) r);
end
$$;

-- Everyone sees what an admin suggests to new members.
create or replace function feed.set_suggestions(account uuid, refs jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  item jsonb;
  target uuid;
  saved integer;
begin
  perform moderation.require(moderation.admit('suggestions'));
  if not identity.has_role(set_suggestions.account, 'admin') then
    raise exception 'kv:forbidden';
  end if;

  if set_suggestions.refs is null or jsonb_typeof(set_suggestions.refs) <> 'array'
     or jsonb_array_length(set_suggestions.refs)
        > kernel.config_int('feed.suggestions_max', 20) then
    raise exception 'kv:invalid';
  end if;

  -- One writer at a time, taken before the targets are checked so none changes
  -- between the check and the insert: the list is replaced whole.
  lock table feed.feed_suggestions in exclusive mode;

  for item in select e from jsonb_array_elements(set_suggestions.refs) e loop
    if jsonb_typeof(item) <> 'object'
       or (select array_agg(k order by k) from jsonb_object_keys(item) k)
          is distinct from array['id', 'kind']
       or coalesce(item ->> 'kind', '') not in ('actor', 'group')
       or coalesce(item ->> 'id', '')
          !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'kv:invalid';
    end if;
    target := (item ->> 'id')::uuid;
    if item ->> 'kind' = 'actor' then
      if exists (select from actors.actors a where a.actor_id = target and a.kind = 'member') then
        raise exception 'kv:invalid';
      end if;
      if not exists (
        select from actors.actors a
        where a.actor_id = target and a.kind = 'page' and a.status = 'active') then
        raise exception 'kv:not_found';
      end if;
    elsif not exists (
      select from groups.groups g where g.group_id = target and g.state = 'active'
        and not groups.is_robots(g.group_id)) then
      raise exception 'kv:not_found';
    end if;
  end loop;

  if (select count(distinct (e ->> 'kind', (e ->> 'id')::uuid))
      from jsonb_array_elements(set_suggestions.refs) e)
     <> jsonb_array_length(set_suggestions.refs) then
    raise exception 'kv:invalid';
  end if;

  delete from feed.feed_suggestions;
  insert into feed.feed_suggestions (kind, ref_id, sort)
  select e ->> 'kind', (e ->> 'id')::uuid, n::integer
  from jsonb_array_elements(set_suggestions.refs) with ordinality as t(e, n);
  get diagnostics saved = row_count;

  perform kernel.emit('suggestions.set', jsonb_build_object(
    'changed_by', set_suggestions.account, 'count', saved));
  return saved;
end
$$;

-- Setting them up -------------------------------------------------------------------------------

-- Makes three new accounts the robots, takes them through sign-up, and makes their group.
-- Returns the group. Running it again with the same accounts changes nothing. To replace
-- them, delete all three accounts first.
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
  insert into groups.robot_groups (group_id) values (the_group);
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

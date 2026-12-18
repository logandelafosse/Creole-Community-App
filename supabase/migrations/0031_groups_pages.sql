-- 0031 the group page and lists (K55).
--
-- group_view: a group's card with my membership and what I may do (read its
-- posts, post, join, leave, see the members), so a screen holds no rule
-- logic. Reading posts is groups.can_view; posting is groups.can_post. Leaving
-- is for a member who isn't the owner (the owner hands over first). The
-- member list is for members only, of public and private groups alike.
--
-- group_members: a group's active members, for its members, oldest first. A
-- member blocked either way, or muted, is left out, as in graph.list_follows.
-- A page's name comes from actors.pages, a person's from member_profiles.
-- A profile a moderator hid keeps its row but loses its name and picture,
-- with hidden true, as content.author_card shows it; its own account sees it.
--
-- actor_groups: the active groups an actor belongs to that the caller may
-- know about: public groups, and private groups the caller is in too. None
-- when the actor is inactive, a block stands either way, or a moderator hid
-- the profile (its own account, and a page's managers, still see it, as in
-- actor_view).
--
-- All three are reads: none is in kernel.write_rpcs and none emits.

-- The member list's order (group_members pages by joined_at, then actor_id).
create index memberships_group_joined on groups.memberships (group_id, joined_at, actor_id);

-- Active members of a group, the count every card shows.
create function groups.member_count("group" uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select count(*)::integer
  from groups.memberships m
  join actors.actors a on a.actor_id = m.actor_id
  where m.group_id = member_count."group" and a.status = 'active'
$$;

create function groups.group_view(account uuid, "group" uuid)
returns table (
  group_id uuid,
  name text,
  description text,
  photo_media_id uuid,
  visibility text,
  join_policy text,
  member_count integer,
  my_role text,
  requested boolean,
  may_read boolean,
  may_post boolean,
  may_join boolean,
  may_leave boolean,
  may_see_members boolean
)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := groups.me(group_view.account);
begin
  return query
  select g.group_id, g.name, g.description, g.photo_media_id, g.visibility, g.join_policy,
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
  where g.group_id = group_view."group" and g.state = 'active';
end
$$;

create function groups.group_members(
  account uuid,
  "group" uuid,
  cursor_at timestamptz default null,
  cursor_id uuid default null,
  page_size integer default 30
)
returns table (
  actor_id uuid,
  kind text,
  name text,
  avatar_media_id uuid,
  hidden boolean,
  role text,
  joined_at timestamptz
)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := groups.me(group_members.account);
begin
  if group_members.page_size is null or group_members.page_size not between 1 and 100
     or (group_members.cursor_at is null) <> (group_members.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;
  if not exists (
    select from groups.groups g where g.group_id = group_members."group" and g.state = 'active'
  ) then
    raise exception 'kv:not_found';
  end if;
  if not exists (
    select from groups.memberships m where m.group_id = group_members."group" and m.actor_id = me
  ) then
    raise exception 'kv:forbidden';
  end if;

  return query
  select a.actor_id, a.kind,
         case when not h.hidden then coalesce(p.display_name, pg.name) end,
         case when not h.hidden then p.avatar_media_id end,
         h.hidden, m.role, m.joined_at
  from groups.memberships m
  join actors.actors a on a.actor_id = m.actor_id
  left join actors.member_profiles p on p.actor_id = a.actor_id
  left join actors.pages pg on pg.actor_id = a.actor_id
  cross join lateral (
    select moderation.is_hidden('profile', a.actor_id)
      and a.account_id is distinct from group_members.account
      and not exists (select from actors.page_roles r
                      where r.page_actor_id = a.actor_id
                        and r.account_id = group_members.account) as hidden
  ) h
  where m.group_id = group_members."group"
    and a.status = 'active'
    and (a.actor_id = me or not graph.hidden_between(me, a.actor_id))
    and (group_members.cursor_at is null
         or (m.joined_at, m.actor_id) > (group_members.cursor_at, group_members.cursor_id))
  order by m.joined_at, m.actor_id
  limit group_members.page_size;
end
$$;

create function groups.actor_groups(account uuid, actor uuid)
returns table (
  group_id uuid,
  name text,
  description text,
  photo_media_id uuid,
  visibility text,
  join_policy text,
  member_count integer,
  my_role text
)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := groups.me(actor_groups.account);
begin
  if not exists (
    select from actors.actors a
    where a.actor_id = actor_groups.actor and a.status = 'active'
      and (not moderation.is_hidden('profile', a.actor_id)
           or coalesce(a.account_id = actor_groups.account, false)
           or exists (select from actors.page_roles r
                      where r.page_actor_id = a.actor_id and r.account_id = actor_groups.account))
  ) or (actor_groups.actor <> me and graph.blocked_between(me, actor_groups.actor)) then
    return;
  end if;

  return query
  select g.group_id, g.name, g.description, g.photo_media_id, g.visibility, g.join_policy,
         groups.member_count(g.group_id), mine.role
  from groups.memberships theirs
  join groups.groups g on g.group_id = theirs.group_id
  left join groups.memberships mine on mine.group_id = g.group_id and mine.actor_id = me
  where theirs.actor_id = actor_groups.actor
    and g.state = 'active'
    and (g.visibility = 'public' or mine.actor_id is not null)
  order by kernel.normalize(g.name), g.group_id
  limit 100;
end
$$;

revoke execute on function
  groups.member_count(uuid), groups.group_view(uuid, uuid),
  groups.group_members(uuid, uuid, timestamptz, uuid, integer), groups.actor_groups(uuid, uuid)
from public, anon, authenticated;
grant execute on function
  groups.member_count(uuid), groups.group_view(uuid, uuid),
  groups.group_members(uuid, uuid, timestamptz, uuid, integer), groups.actor_groups(uuid, uuid)
to service_role;

-- api ---------------------------------------------------------------------------------

create function api.group_view("group" uuid)
returns table (
  group_id uuid, name text, description text, photo_media_id uuid, visibility text,
  join_policy text, member_count integer, my_role text, requested boolean, may_read boolean,
  may_post boolean, may_join boolean, may_leave boolean, may_see_members boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from groups.group_view(auth.uid(), group_view."group");
end
$$;

create function api.group_members(
  "group" uuid, cursor_at timestamptz default null, cursor_id uuid default null,
  page_size integer default 30
)
returns table (
  actor_id uuid, kind text, name text, avatar_media_id uuid, hidden boolean, role text,
  joined_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from groups.group_members(
    auth.uid(), group_members."group", group_members.cursor_at, group_members.cursor_id,
    group_members.page_size);
end
$$;

create function api.actor_groups(actor uuid)
returns table (
  group_id uuid, name text, description text, photo_media_id uuid, visibility text,
  join_policy text, member_count integer, my_role text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from groups.actor_groups(auth.uid(), actor_groups.actor);
end
$$;

revoke execute on function
  api.group_view(uuid), api.group_members(uuid, timestamptz, uuid, integer),
  api.actor_groups(uuid)
from public, anon, authenticated;
grant execute on function
  api.group_view(uuid), api.group_members(uuid, timestamptz, uuid, integer),
  api.actor_groups(uuid)
to authenticated, service_role;

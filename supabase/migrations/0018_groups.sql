-- 0018 groups (K44): groups, memberships and join requests; joining,
-- leaving and search; the predicates other modules ask.
--
-- Members join through their own member actor. A group is public (anyone
-- reads its posts) or private (members only), and open (join at once) or
-- approval (an organizer accepts a request). Any group's card (name,
-- description, photo, member count) is listed and searchable, private ones
-- included (default for decision K57). The member list and posts of a private
-- group are for members only: the tables have no read grant, and the api
-- returns no member rows.
--
-- Organizers include the owner. groups.is_organizer is the authority for the
-- `group` moderation scope. Creating groups and the organizer RPCs (requests,
-- removals, organizers, handing over ownership) come with later issues.

create schema if not exists groups;
revoke all on schema groups from public, anon;
grant usage on schema groups to authenticated, service_role;

alter default privileges in schema groups revoke execute on functions from public;
alter default privileges in schema groups revoke execute on functions from anon, authenticated;

-- Tables -------------------------------------------------------------------

create table groups.groups (
  group_id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 80),
  description text check (length(description) <= 1000),
  -- Points at media (purpose 'group'); registered in media.referrers below.
  photo_media_id uuid,
  visibility text not null check (visibility in ('public', 'private')),
  join_policy text not null check (join_policy in ('open', 'approval')),
  state text not null default 'active' check (state in ('active', 'deleted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Search matches names and descriptions without case or accents.
create index groups_name_search
  on groups.groups using gin (kernel.normalize(name) extensions.gin_trgm_ops);
create index groups_description_search
  on groups.groups using gin (kernel.normalize(description) extensions.gin_trgm_ops);
-- Browsing with no search term, in search_groups' order and cursor.
create index groups_name_order
  on groups.groups (kernel.normalize(name), group_id) where state = 'active';

create table groups.memberships (
  group_id uuid not null references groups.groups (group_id) on delete cascade,
  actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  role text not null default 'member' check (role in ('member', 'organizer', 'owner')),
  joined_at timestamptz not null default now(),
  primary key (group_id, actor_id)
);
create index memberships_actor on groups.memberships (actor_id);
-- One owner per group.
create unique index memberships_one_owner on groups.memberships (group_id) where role = 'owner';

create table groups.join_requests (
  request_id uuid primary key default gen_random_uuid(),
  group_id uuid not null references groups.groups (group_id) on delete cascade,
  actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  state text not null default 'pending'
    check (state in ('pending', 'approved', 'declined', 'withdrawn')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  check ((state = 'pending') = (decided_at is null))
);
-- At most one pending request per member and group.
create unique index join_requests_one_pending
  on groups.join_requests (group_id, actor_id) where state = 'pending';
create index join_requests_queue
  on groups.join_requests (group_id, created_at) where state = 'pending';

-- RLS on with no policies: every read goes through the functions below.
alter table groups.groups enable row level security;
alter table groups.memberships enable row level security;
alter table groups.join_requests enable row level security;

revoke all on all tables in schema groups from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema groups to service_role;

-- Wiring into lower modules --------------------------------------------------

insert into media.referrers values ('groups', 'groups', 'photo_media_id');

-- Placeholders until Logan sets them (K40), like the limits in 0015.
insert into kernel.config (key, value) values
  ('moderation.limit_join_group_new', '{"count": 20, "period_seconds": 86400}'),
  ('moderation.limit_join_group_standard', '{"count": 50, "period_seconds": 86400}'),
  ('moderation.limit_join_group_low', '{"count": 10, "period_seconds": 86400}')
on conflict (key) do nothing;

-- Predicates for other modules -----------------------------------------------
-- Each answers only when the server asks or when `account` is the caller, so
-- a member can't use them to find out who belongs to a private group.

create function groups.may_ask_about(account uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is null or auth.uid() = may_ask_about.account
$$;

-- `viewer` may read the group's posts: an active public group, or a private
-- one the viewer belongs to.
create function groups.can_view(viewer uuid, "group" uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select groups.may_ask_about(can_view.viewer)
    and exists (
      select from groups.groups g
      where g.group_id = can_view."group" and g.state = 'active'
        and (
          g.visibility = 'public'
          or exists (
            select from groups.memberships m
            where m.group_id = g.group_id and m.actor_id = actors.actor_of(can_view.viewer)
          )
        )
    )
$$;

-- `account` may post in the group: a member of any role, able to take part,
-- in an active group.
create function groups.can_post(account uuid, "group" uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select groups.may_ask_about(can_post.account)
    and identity.can_participate(can_post.account)
    and exists (
      select from groups.memberships m
      join groups.groups g on g.group_id = m.group_id
      join actors.actors a on a.actor_id = m.actor_id
      where m.group_id = can_post."group" and g.state = 'active'
        and a.account_id = can_post.account and a.status = 'active'
    )
$$;

-- `account` organizes the group (organizer or owner). Fits
-- moderation.scopes.authority_fn (account, scope_id).
create function groups.is_organizer(account uuid, "group" uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select groups.may_ask_about(is_organizer.account)
    and exists (
      select from groups.memberships m
      join groups.groups g on g.group_id = m.group_id
      join actors.actors a on a.actor_id = m.actor_id
      where m.group_id = is_organizer."group" and g.state = 'active'
        and m.role in ('organizer', 'owner')
        and a.account_id = is_organizer.account and a.status = 'active'
    )
$$;

-- The active groups the account belongs to (for the group and following
-- timelines).
create function groups.member_group_ids(account uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.group_id
  from groups.memberships m
  join groups.groups g on g.group_id = m.group_id
  where groups.may_ask_about(member_group_ids.account)
    and m.actor_id = actors.actor_of(member_group_ids.account)
    and g.state = 'active'
$$;

insert into moderation.scopes (kind, authority_fn)
values ('group', 'groups.is_organizer(uuid,uuid)');

-- Writes ----------------------------------------------------------------------------------

-- The caller's member actor, after checking they may take part.
create function groups.me(account uuid)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  actor uuid;
begin
  perform identity.require_participant(me.account);
  actor := actors.actor_of(me.account);
  if actor is null then
    raise exception 'kv:not_found';
  end if;
  return actor;
end
$$;

-- Join an open group at once ('joined'), or ask to join an approval group
-- ('requested'). Already a member: 'joined'. Already asked: 'requested',
-- with no second request.
create function groups.join(account uuid, "group" uuid)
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
  if not found then
    raise exception 'kv:not_found';
  end if;

  if exists (
    select from groups.memberships m where m.group_id = target.group_id and m.actor_id = me
  ) then
    return 'joined';
  end if;

  if target.join_policy = 'open' then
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

-- Leave the group, and withdraw a pending request. Not a member is fine.
-- The owner must hand over ownership first. No event: nobody is told.
create function groups.leave(account uuid, "group" uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := groups.me(leave.account);
  my_role text;
begin
  -- Lock my row so a hand-over running at the same time can't leave the
  -- group with no owner: it waits for us, or we see its result.
  select m.role into my_role
  from groups.memberships m
  where m.group_id = leave."group" and m.actor_id = me
  for update;
  if my_role = 'owner' then
    raise exception 'kv:owner_must_hand_over';
  end if;

  delete from groups.memberships m
  where m.group_id = leave."group" and m.actor_id = me;

  update groups.join_requests r set state = 'withdrawn', decided_at = now()
  where r.group_id = leave."group" and r.actor_id = me and r.state = 'pending';
end
$$;

-- Reads -----------------------------------------------------------------------------------

-- A group's card as the caller sees it: no member list, only a count of
-- active members, the caller's own role, whether they have asked to join and
-- whether they may post.
-- No row for a group that doesn't exist or was deleted.
create function groups.get_group(account uuid, "group" uuid)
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
  may_post boolean
)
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
  where g.group_id = get_group."group" and g.state = 'active';
end
$$;

-- Groups whose name or description contains `search`, ignoring case and
-- accents; every active group when `search` is empty. Ordered by name; page
-- with the last row's name and id.
create function groups.search_groups(
  account uuid,
  search text default null,
  cursor_name text default null,
  cursor_id uuid default null,
  page_size integer default 30
)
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

revoke execute on all functions in schema groups from public, anon, authenticated;
grant execute on all functions in schema groups to service_role;
-- Other modules' RLS and invoker views call these as the member.
grant execute on function groups.can_view(uuid, uuid), groups.can_post(uuid, uuid),
  groups.is_organizer(uuid, uuid), groups.member_group_ids(uuid), groups.may_ask_about(uuid)
to authenticated;

-- api ---------------------------------------------------------------------------------

-- join records a request event. leave only takes something back, so it
-- records no event, like unfollow.
insert into kernel.write_rpcs (object) values
  ('api."join"(uuid)'),
  ('groups."join"(uuid,uuid)')
on conflict do nothing;

create function api.join("group" uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return groups.join(auth.uid(), "join"."group");
end
$$;

create function api.leave("group" uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform groups.leave(auth.uid(), leave."group");
end
$$;

create function api.get_group("group" uuid)
returns table (
  group_id uuid, name text, description text, photo_media_id uuid, visibility text,
  join_policy text, member_count integer, my_role text, requested boolean, may_post boolean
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
  return query select * from groups.get_group(auth.uid(), get_group."group");
end
$$;

create function api.search_groups(
  search text default null, cursor_name text default null, cursor_id uuid default null,
  page_size integer default 30
)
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
  return query select * from groups.search_groups(
    auth.uid(), search_groups.search, search_groups.cursor_name, search_groups.cursor_id,
    search_groups.page_size);
end
$$;

revoke execute on function
  api.join(uuid), api.leave(uuid), api.get_group(uuid),
  api.search_groups(text, text, uuid, integer)
from public, anon, authenticated;
grant execute on function
  api.join(uuid), api.leave(uuid), api.get_group(uuid),
  api.search_groups(text, text, uuid, integer)
to authenticated, service_role;

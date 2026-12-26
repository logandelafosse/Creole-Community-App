-- 0124 a removal from a group holds, and a private group is always joined by asking.
--
-- * groups.removals remembers who an organizer removed. In a group anyone can join, such a
--   person no longer joins at once: api.join makes a request, as in a group that approves
--   members, and an organizer's yes adds them back and forgets the removal. A decline leaves
--   it. Leaving a group on one's own is not a removal.
-- * api.group_view gives a removed person the join policy that applies to them, so the app
--   offers "Ask to join".
-- * A private group's posts are for its members, so a private group can't be one anyone can
--   join: a table check, which every way of making or changing a group meets (api.create_group
--   answers kv:invalid). Private groups that were open now ask.
-- * People removed before this migration were not recorded.
-- * The row goes with the group or the account (on delete cascade), so an account purge
--   leaves nothing.
-- * The functions are written out from their newest versions (0018, 0031, 0033); the grants
--   stay.

create table groups.removals (
  group_id uuid not null references groups.groups (group_id) on delete cascade,
  actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  removed_at timestamptz not null default now(),
  primary key (group_id, actor_id)
);
create index removals_actor on groups.removals (actor_id);
-- Server only, like the other groups tables.
alter table groups.removals enable row level security;
revoke all on groups.removals from public, anon, authenticated;
grant select, insert, update, delete on groups.removals to service_role;

update groups.groups set join_policy = 'approval', updated_at = now()
where visibility = 'private' and join_policy = 'open';
alter table groups.groups add constraint groups_private_asks
  check (visibility <> 'private' or join_policy = 'approval');

create function groups.was_removed("group" uuid, actor uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select from groups.removals x
    where x.group_id = was_removed."group" and x.actor_id = was_removed.actor)
$$;
revoke execute on function groups.was_removed(uuid, uuid) from public, anon, authenticated;

create or replace function groups.remove_member(account uuid, "group" uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid;
  their_role text;
begin
  perform moderation.require(moderation.admit('manage_group'));
  me := groups.me(remove_member.account);
  if remove_member.actor = me then
    raise exception 'kv:invalid';
  end if;
  perform groups.require_organizer(remove_member.account, remove_member."group");

  their_role := groups.lock_member(remove_member."group", remove_member.actor);
  if their_role = 'organizer' and not groups.is_owner(me, remove_member."group") then
    raise exception 'kv:forbidden';
  end if;

  delete from groups.memberships m
  where m.group_id = remove_member."group" and m.actor_id = remove_member.actor;
  insert into groups.removals (group_id, actor_id)
  values (remove_member."group", remove_member.actor)
  on conflict (group_id, actor_id) do update set removed_at = now();

  perform kernel.emit('group.member_removed', jsonb_build_object(
    'group_id', remove_member."group",
    'actor_id', remove_member.actor,
    'by_actor_id', me));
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
  if not found then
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

create or replace function groups.decide_join_request(account uuid, request uuid, approve boolean)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid;
  target groups.join_requests;
begin
  perform moderation.require(moderation.admit('manage_group'));
  me := groups.me(decide_join_request.account);
  if decide_join_request.approve is null then
    raise exception 'kv:invalid';
  end if;

  -- Lock the request so two organizers can't both answer it.
  select * into target
  from groups.join_requests r
  where r.request_id = decide_join_request.request
  for update;
  if not found then
    raise exception 'kv:not_found';
  end if;
  perform groups.require_organizer(decide_join_request.account, target.group_id);
  if target.state <> 'pending' then
    raise exception 'kv:already_decided';
  end if;
  if decide_join_request.approve and not exists (
    select from actors.actors a where a.actor_id = target.actor_id and a.status = 'active'
  ) then
    raise exception 'kv:not_found';
  end if;

  update groups.join_requests r
  set state = case when decide_join_request.approve then 'approved' else 'declined' end,
      decided_at = now()
  where r.request_id = target.request_id;

  if decide_join_request.approve then
    insert into groups.memberships (group_id, actor_id, role)
    values (target.group_id, target.actor_id, 'member')
    on conflict do nothing;
    delete from groups.removals x
    where x.group_id = target.group_id and x.actor_id = target.actor_id;
  end if;

  perform kernel.emit('group.join_decided', jsonb_build_object(
    'request_id', target.request_id,
    'group_id', target.group_id,
    'actor_id', target.actor_id,
    'approved', decide_join_request.approve,
    'by_actor_id', me,
    'recipient_actor_ids', jsonb_build_array(target.actor_id)));
end
$$;

create or replace function groups.group_view(account uuid, "group" uuid)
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
  where g.group_id = group_view."group" and g.state = 'active';
end
$$;

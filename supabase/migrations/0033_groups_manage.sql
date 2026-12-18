-- 0033 managing a group's members (K58).
--
-- Organizers (organizer or owner, groups.is_organizer) of a group list its
-- pending join requests, approve or decline them, and remove members. Only
-- the owner names organizers or removes an organizer, and nobody can remove or
-- demote the owner. Each is refused with kv:forbidden for anyone else, an
-- organizer of another group included.
--
-- Approving makes the requester a member; member counts are computed
-- (groups.member_count), so the count grows with it. Removing deletes the
-- membership: groups.can_view, group_view and the timelines read memberships
-- as they are, so a removed member loses a private group's posts at once.
--
-- The writes pass moderation.admit with their own action kind,
-- 'manage_group', so they don't use up the create-a-group or join limits; it
-- has no limit rows, so it is not rate-limited (K40 may add some).
--
-- Events, ids only: group.join_decided (to the requester), group.member_removed
-- and group.organizer_set. The moderation log the plan names
-- (moderation.log_action, moderation.actions) doesn't exist yet: it comes with
-- moderation actions (K87). Until then group.member_removed is the record of
-- a removal.

-- Let admit take organizer actions under their own kind (body as in 0020).
create or replace function moderation.admit(action_kind text, body text default null)
returns moderation.admission
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  account uuid := auth.uid();
  problem text;
  suspended_until timestamptz;
  tier text;
  lim record;
  win timestamptz;
  used integer;
  hit record;
  result moderation.admission := ('allow', null, null)::moderation.admission;
begin
  if action_kind not in (
    'post', 'comment', 'reaction', 'message', 'profile', 'page', 'group', 'manage_group',
    'event', 'report', 'follow', 'join_group', 'claim', 'unfurl'
  ) then
    raise exception 'kv:invalid' using detail = 'unknown action kind ' || coalesce(action_kind, 'null');
  end if;

  if account is null then
    return ('reject', 'unauthenticated', null)::moderation.admission;
  end if;

  problem := identity.participation_problem(account);
  if problem is not null then
    return ('reject', problem, null)::moderation.admission;
  end if;

  select max(s.until) into suspended_until
  from moderation.sanctions s
  where s.account_id = account
    and s.kind = 'suspension'
    and s.starts_at <= now()
    and s.until > now();
  if suspended_until is not null then
    return ('reject', 'suspended', suspended_until)::moderation.admission;
  end if;

  tier := moderation.trust_tier(account);
  select * into lim from moderation.limit_for(action_kind, tier);
  if found then
    win := to_timestamp(
      floor(extract(epoch from now()) / lim.period_seconds) * lim.period_seconds);
    select c.count into used
    from moderation.rate_counters c
    where c.account_id = account and c.action_kind = admit.action_kind
      and c.window_start = win and c.period_seconds = lim.period_seconds;
    if coalesce(used, 0) >= lim.max_count then
      return ('reject', 'rate_limited', win + make_interval(secs => lim.period_seconds))
        ::moderation.admission;
    end if;
  end if;

  if body is not null then
    select * into hit from moderation.filter_match(body);
    if found and hit.list = 'block' then
      return ('reject', 'blocked_term', null)::moderation.admission;
    elsif found then
      result := ('hold', 'held_term', null)::moderation.admission;
    end if;
  end if;

  if result.decision = 'allow' and tier = 'low' and action_kind in ('post', 'comment') then
    result := ('hold', 'held_for_review', null)::moderation.admission;
  end if;

  -- Count the write. It rolls back with the write if the write fails.
  if lim.max_count is not null then
    insert into moderation.rate_counters as c
      (account_id, action_kind, window_start, period_seconds, count)
    values (account, admit.action_kind, win, lim.period_seconds, 1)
    on conflict on constraint rate_counters_pkey
    do update set count = c.count + 1;
  end if;

  return result;
end
$$;


-- Requests and removals -------------------------------------------------------------

-- The caller organizes the group, or kv:forbidden. Stable, with no row lock,
-- so the read-only list can call it. An owner demoting the caller at the same
-- moment is an accepted race; the writes still lock the target row.
create function groups.require_organizer(account uuid, "group" uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not coalesce(groups.is_organizer(require_organizer.account, require_organizer."group"),
                  false) then
    raise exception 'kv:forbidden';
  end if;
end
$$;

-- A group's pending requests, oldest first, as the member list shows people:
-- a profile a moderator hid has no name or picture. Requests from inactive
-- actors are left out. At most 100; the rest show once these are decided.
create function groups.list_join_requests(account uuid, "group" uuid)
returns table (
  request_id uuid,
  actor_id uuid,
  kind text,
  name text,
  avatar_media_id uuid,
  hidden boolean,
  created_at timestamptz
)
language plpgsql
stable
set search_path = ''
as $$
begin
  perform groups.me(list_join_requests.account);
  perform groups.require_organizer(list_join_requests.account, list_join_requests."group");

  return query
  select r.request_id, a.actor_id, a.kind,
         case when not h.hidden then coalesce(p.display_name, pg.name) end,
         case when not h.hidden then p.avatar_media_id end,
         h.hidden, r.created_at
  from groups.join_requests r
  join actors.actors a on a.actor_id = r.actor_id
  left join actors.member_profiles p on p.actor_id = a.actor_id
  left join actors.pages pg on pg.actor_id = a.actor_id
  cross join lateral (select moderation.is_hidden('profile', a.actor_id) as hidden) h
  where r.group_id = list_join_requests."group" and r.state = 'pending' and a.status = 'active'
  order by r.created_at, r.request_id
  limit 100;
end
$$;

-- Approve (the requester becomes a member) or decline a pending request.
-- A request someone already answered or withdrew: kv:already_decided. A
-- requester whose actor is no longer active can't be approved: kv:not_found.
create function groups.decide_join_request(account uuid, request uuid, approve boolean)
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

-- The actor owns the active group.
create function groups.is_owner(actor uuid, "group" uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select from groups.memberships m
    join groups.groups g on g.group_id = m.group_id
    where m.group_id = is_owner."group" and m.actor_id = is_owner.actor
      and m.role = 'owner' and g.state = 'active')
$$;

-- The target's role, with their membership row locked (as leave locks its
-- own), so a removal and a change of role don't cross. kv:not_found when they
-- aren't a member; the owner's role can't change: kv:owner_role_fixed.
create function groups.lock_member("group" uuid, actor uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  found_role text;
begin
  select m.role into found_role
  from groups.memberships m
  where m.group_id = lock_member."group" and m.actor_id = lock_member.actor
  for update;
  if found_role is null then
    raise exception 'kv:not_found';
  elsif found_role = 'owner' then
    raise exception 'kv:owner_role_fixed';
  end if;
  return found_role;
end
$$;

-- Remove a member. Organizers remove members; only the owner removes an
-- organizer. Nobody removes themselves here (kv:invalid): they use leave.
create function groups.remove_member(account uuid, "group" uuid, actor uuid)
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

  perform kernel.emit('group.member_removed', jsonb_build_object(
    'group_id', remove_member."group",
    'actor_id', remove_member.actor,
    'by_actor_id', me));
end
$$;

-- Name a member organizer (`on`) or make an organizer a member again. Owner
-- only. Only people (member actors) organize; a page: kv:invalid.
create function groups.set_organizer(account uuid, "group" uuid, actor uuid, "on" boolean)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid;
  their_role text;
  new_role text := case when set_organizer."on" then 'organizer' else 'member' end;
begin
  perform moderation.require(moderation.admit('manage_group'));
  me := groups.me(set_organizer.account);
  if set_organizer."on" is null then
    raise exception 'kv:invalid';
  end if;
  perform groups.require_organizer(set_organizer.account, set_organizer."group");
  if not groups.is_owner(me, set_organizer."group") then
    raise exception 'kv:forbidden';
  end if;

  their_role := groups.lock_member(set_organizer."group", set_organizer.actor);
  if not exists (
    select from actors.actors a where a.actor_id = set_organizer.actor and a.kind = 'member'
  ) then
    raise exception 'kv:invalid';
  end if;
  if their_role = new_role then
    return;
  end if;

  update groups.memberships m set role = new_role
  where m.group_id = set_organizer."group" and m.actor_id = set_organizer.actor;

  perform kernel.emit('group.organizer_set', jsonb_build_object(
    'group_id', set_organizer."group",
    'actor_id', set_organizer.actor,
    'organizer', set_organizer."on",
    'by_actor_id', me));
end
$$;

revoke execute on function
  groups.require_organizer(uuid, uuid), groups.list_join_requests(uuid, uuid),
  groups.decide_join_request(uuid, uuid, boolean), groups.lock_member(uuid, uuid),
  groups.remove_member(uuid, uuid, uuid), groups.is_owner(uuid, uuid),
  groups.set_organizer(uuid, uuid, uuid, boolean)
from public, anon, authenticated;
grant execute on function
  groups.require_organizer(uuid, uuid), groups.list_join_requests(uuid, uuid),
  groups.decide_join_request(uuid, uuid, boolean), groups.lock_member(uuid, uuid),
  groups.remove_member(uuid, uuid, uuid), groups.is_owner(uuid, uuid),
  groups.set_organizer(uuid, uuid, uuid, boolean)
to service_role;

-- api ---------------------------------------------------------------------------------

-- set_organizer is a write by its name; the other two are registered here.
insert into kernel.write_rpcs (object) values
  ('api.decide_join_request(uuid,boolean)'),
  ('groups.decide_join_request(uuid,uuid,boolean)'),
  ('api.remove_member(uuid,uuid)'),
  ('groups.remove_member(uuid,uuid,uuid)')
on conflict do nothing;

create function api.list_join_requests("group" uuid)
returns table (
  request_id uuid, actor_id uuid, kind text, name text, avatar_media_id uuid, hidden boolean,
  created_at timestamptz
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
  return query select * from groups.list_join_requests(auth.uid(), list_join_requests."group");
end
$$;

create function api.decide_join_request(request uuid, approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform groups.decide_join_request(auth.uid(), decide_join_request.request,
    decide_join_request.approve);
end
$$;

create function api.remove_member("group" uuid, actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform groups.remove_member(auth.uid(), remove_member."group", remove_member.actor);
end
$$;

create function api.set_organizer("group" uuid, actor uuid, "on" boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform groups.set_organizer(auth.uid(), set_organizer."group", set_organizer.actor,
    set_organizer."on");
end
$$;

revoke execute on function
  api.list_join_requests(uuid), api.decide_join_request(uuid, boolean),
  api.remove_member(uuid, uuid), api.set_organizer(uuid, uuid, boolean)
from public, anon, authenticated;
grant execute on function
  api.list_join_requests(uuid), api.decide_join_request(uuid, boolean),
  api.remove_member(uuid, uuid), api.set_organizer(uuid, uuid, boolean)
to authenticated, service_role;

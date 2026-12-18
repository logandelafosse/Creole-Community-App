-- 0029 groups a member may post in (K53): the composer's group choices.
--
-- The active groups the caller belongs to and may post in (groups.can_post),
-- by name ignoring case and accents. An account that may not take part is
-- refused, as by every other read (kv:not_active). Only the card fields the
-- composer shows: name, photo, visibility and the caller's role.

create function groups.postable_groups(account uuid)
returns table (
  group_id uuid,
  name text,
  photo_media_id uuid,
  visibility text,
  my_role text
)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := groups.me(postable_groups.account);
begin
  return query
  select g.group_id, g.name, g.photo_media_id, g.visibility, m.role
  from groups.memberships m
  join groups.groups g on g.group_id = m.group_id
  where m.actor_id = me
    and g.state = 'active'
    and groups.can_post(postable_groups.account, g.group_id)
  order by kernel.normalize(g.name), g.group_id;
end
$$;

revoke execute on function groups.postable_groups(uuid) from public, anon, authenticated;
grant execute on function groups.postable_groups(uuid) to service_role;

create function api.postable_groups()
returns table (
  group_id uuid, name text, photo_media_id uuid, visibility text, my_role text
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
  return query select * from groups.postable_groups(auth.uid());
end
$$;

revoke execute on function api.postable_groups() from public, anon, authenticated;
grant execute on function api.postable_groups() to authenticated, service_role;

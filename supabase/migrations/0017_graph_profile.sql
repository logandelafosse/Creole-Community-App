-- 0017 profile counts (K42).
--
-- A profile shows how many people follow the member or page and how many it
-- follows, counted the way the follower lists show them: active actors that
-- aren't hidden from the caller. A profile is unavailable when there is a
-- block either way, the same as for an account that left, so the counts say
-- nothing then. A mute only hides posts: the muted actor's profile and lists
-- stay readable, so the caller can find them to unmute.

create function graph.follow_counts(account uuid, actor uuid)
returns table (followers integer, following integer)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := graph.me(follow_counts.account);
begin
  if follow_counts.actor <> me and graph.blocked_between(me, follow_counts.actor) then
    return;
  end if;
  if not exists (
    select from actors.actors a
    where a.actor_id = follow_counts.actor and a.status = 'active'
  ) then
    return;
  end if;

  return query
  select
    (select count(*)::integer
     from graph.follows f
     join actors.actors a on a.actor_id = f.follower_actor_id
     where f.followee_actor_id = follow_counts.actor
       and a.status = 'active'
       and (a.actor_id = me or not graph.hidden_between(me, a.actor_id))),
    (select count(*)::integer
     from graph.follows f
     join actors.actors a on a.actor_id = f.followee_actor_id
     where f.follower_actor_id = follow_counts.actor
       and a.status = 'active'
       and (a.actor_id = me or not graph.hidden_between(me, a.actor_id)));
end
$$;

-- The lists now hide a whole profile only on a block, like the counts.
create or replace function graph.list_follows(
  account uuid,
  actor uuid,
  direction text,
  cursor_at timestamptz default null,
  cursor_id uuid default null,
  page_size integer default 30
)
returns table (
  actor_id uuid,
  kind text,
  name text,
  avatar_media_id uuid,
  followed_at timestamptz
)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := graph.me(list_follows.account);
begin
  if list_follows.direction not in ('followers', 'following')
     or list_follows.page_size not between 1 and 100
     or (list_follows.cursor_at is null) <> (list_follows.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;
  if list_follows.actor <> me and graph.blocked_between(me, list_follows.actor) then
    return;
  end if;

  return query
  select a.actor_id, a.kind, coalesce(m.display_name, p.name), m.avatar_media_id, f.created_at
  from graph.follows f
  join actors.actors a on a.actor_id = case list_follows.direction
    when 'followers' then f.follower_actor_id else f.followee_actor_id end
  left join actors.member_profiles m on m.actor_id = a.actor_id
  left join actors.pages p on p.actor_id = a.actor_id
  where case list_follows.direction
          when 'followers' then f.followee_actor_id else f.follower_actor_id end
        = list_follows.actor
    and a.status = 'active'
    and (a.actor_id = me or not graph.hidden_between(me, a.actor_id))
    and (list_follows.cursor_at is null
         or (f.created_at, a.actor_id) < (list_follows.cursor_at, list_follows.cursor_id))
  order by f.created_at desc, a.actor_id desc
  limit list_follows.page_size;
end
$$;

revoke execute on function graph.follow_counts(uuid, uuid) from public, anon, authenticated;
grant execute on function graph.follow_counts(uuid, uuid) to service_role;

create function api.follow_counts(actor uuid)
returns table (followers integer, following integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from graph.follow_counts(auth.uid(), follow_counts.actor);
end
$$;

revoke execute on function api.follow_counts(uuid) from public, anon, authenticated;
grant execute on function api.follow_counts(uuid) to authenticated, service_role;

-- 0097 people you mute: a list to unmute from, and no mute for a source's page.
--
-- * api.my_muted lists the people and pages the caller mutes, newest first, a page at a
--   time. A muted actor is left out of the caller's lists, posts and directory, so this
--   list is the way back to Unmute. Like api.my_blocked it has active actors only; one
--   that comes back shows again. A hidden profile keeps its row, without a name or picture.
-- * A source's page (Jou Jordi, Nouzot) publishes what the News tab and the calendar
--   show, so muting it would empty them. api.mute now refuses one with kv:invalid, and
--   api.relationship says in can_mute whether to offer Mute. The rule is in the api
--   functions because graph (L3) may not read sources (L7). Mutes made before this stay,
--   and are listed and unmuted like any other.

-- graph ---------------------------------------------------------------------------------

create index mutes_recent on graph.mutes (muter_actor_id, created_at desc, muted_actor_id desc);

-- The actors the caller mutes, newest first. Page with the last row's muted_at and actor_id.
create function graph.my_muted(
  account uuid,
  cursor_at timestamptz default null,
  cursor_id uuid default null,
  page_size integer default 30
)
returns table (actor_id uuid, kind text, name text, avatar_media_id uuid, muted_at timestamptz)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := graph.me(my_muted.account);
begin
  if my_muted.page_size is null or my_muted.page_size not between 1 and 100
     or (my_muted.cursor_at is null) <> (my_muted.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;

  return query
  select a.actor_id, a.kind, coalesce(m.display_name, p.name), m.avatar_media_id, k.created_at
  from graph.mutes k
  join actors.actors a on a.actor_id = k.muted_actor_id
  left join actors.member_profiles m on m.actor_id = a.actor_id
  left join actors.pages p on p.actor_id = a.actor_id
  where k.muter_actor_id = me
    and a.status = 'active'
    and (my_muted.cursor_at is null
         or (k.created_at, k.muted_actor_id) < (my_muted.cursor_at, my_muted.cursor_id))
  order by k.created_at desc, k.muted_actor_id desc
  limit my_muted.page_size;
end
$$;

revoke all on function graph.my_muted(uuid, timestamptz, uuid, integer)
from public, anon, authenticated;
grant execute on function graph.my_muted(uuid, timestamptz, uuid, integer) to service_role;

-- sources -------------------------------------------------------------------------------

-- Whether `actor` is the page a source publishes as.
create function sources.is_source_page(actor uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select from sources.sources s where s.page_actor_id = is_source_page.actor
  )
$$;

revoke all on function sources.is_source_page(uuid) from public, anon, authenticated;
grant execute on function sources.is_source_page(uuid) to service_role;

-- api -----------------------------------------------------------------------------------

create function api.my_muted(
  cursor_at timestamptz default null,
  cursor_id uuid default null,
  page_size integer default 30
)
returns table (actor_id uuid, kind text, name text, avatar_media_id uuid, muted_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query
  select l.actor_id, l.kind,
    case when h.hidden then null else l.name end,
    case when h.hidden then null else l.avatar_media_id end,
    l.muted_at
  from graph.my_muted(auth.uid(), my_muted.cursor_at, my_muted.cursor_id, my_muted.page_size) l
  cross join lateral (
    select moderation.profile_hidden_from(auth.uid(), l.actor_id) as hidden) h;
end
$$;

revoke all on function api.my_muted(timestamptz, uuid, integer) from public, anon, authenticated;
grant execute on function api.my_muted(timestamptz, uuid, integer) to authenticated, service_role;

create or replace function api.mute(actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  if sources.is_source_page(mute.actor) then
    raise exception 'kv:invalid';
  end if;
  perform graph.mute(auth.uid(), mute.actor);
end
$$;

-- A new column needs a new function; the app reads a missing can_mute as true.
drop function api.relationship(uuid);
create function api.relationship(actor uuid)
returns table (
  following boolean, followed_by boolean, blocking boolean, muting boolean, can_mute boolean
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
  return query
  select r.*, not sources.is_source_page(relationship.actor)
  from graph.relationship(auth.uid(), relationship.actor) r;
end
$$;

revoke all on function api.relationship(uuid) from public, anon, authenticated;
grant execute on function api.relationship(uuid) to authenticated, service_role;

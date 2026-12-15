-- 0013 graph (K37): follows, blocks and mutes between actors, and the one
-- predicate that hides actors from each other.
--
-- Members act through their own member actor. A follow needs no approval.
-- A block removes follows both ways in the same transaction. A mute is quiet:
-- the muted actor is not told, and no event is recorded.
--
-- Only this module reads graph.blocks and graph.mutes (checked by
-- supabase/tests/040_graph.test.sql). Other modules ask graph.hidden_between.
-- Nobody can find out who blocked or muted them: the tables have no read
-- grant, and the predicates answer only about the caller's own actors.

create schema if not exists graph;
revoke all on schema graph from public, anon;
grant usage on schema graph to authenticated, service_role;

alter default privileges in schema graph revoke execute on functions from public;
alter default privileges in schema graph revoke execute on functions from anon, authenticated;

-- Tables -------------------------------------------------------------------

create table graph.follows (
  follower_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  followee_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_actor_id, followee_actor_id),
  check (follower_actor_id <> followee_actor_id)
);
create index follows_followee on graph.follows (followee_actor_id, created_at desc);
create index follows_follower_recent on graph.follows (follower_actor_id, created_at desc);

create table graph.blocks (
  blocker_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  blocked_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_actor_id, blocked_actor_id),
  check (blocker_actor_id <> blocked_actor_id)
);
create index blocks_blocked on graph.blocks (blocked_actor_id, blocker_actor_id);

create table graph.mutes (
  muter_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  muted_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (muter_actor_id, muted_actor_id),
  check (muter_actor_id <> muted_actor_id)
);

-- RLS on with no policies: every read goes through the functions below.
alter table graph.follows enable row level security;
alter table graph.blocks enable row level security;
alter table graph.mutes enable row level security;

revoke all on all tables in schema graph from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema graph to service_role;

-- Predicates for other modules ------------------------------------------------------

-- True when the server asks, or when `actor` is one the signed-in caller can
-- act as. The predicates answer only for these, so a member can't test
-- whether two other people have blocked each other.
create function graph.may_ask_about(actor uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is null or actors.can_act_as(auth.uid(), may_ask_about.actor)
$$;

-- `a` follows `b`. Follows are public to members (follower lists show them).
create function graph.follows(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select from graph.follows f
    where f.follower_actor_id = follows.a and f.followee_actor_id = follows.b
  )
$$;

-- A block either way between `a` and `b`. False when the caller is neither.
create function graph.blocked_between(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (graph.may_ask_about(blocked_between.a) or graph.may_ask_about(blocked_between.b))
    and exists (
      select from graph.blocks k
      where (k.blocker_actor_id = blocked_between.a and k.blocked_actor_id = blocked_between.b)
         or (k.blocker_actor_id = blocked_between.b and k.blocked_actor_id = blocked_between.a)
    )
$$;

-- Hide `actor` from `viewer`: a block either way, or the viewer muted the
-- actor. Every module that shows people or their posts filters on this.
-- False when the caller can't act as the viewer.
create function graph.hidden_between(viewer uuid, actor uuid)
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
    )
$$;

-- Writes ----------------------------------------------------------------------------------

-- The caller's member actor, after checking they may take part.
create function graph.me(account uuid)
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

-- An active actor other than `me`, or kv:not_found / kv:invalid.
create function graph.require_other(me uuid, actor uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if require_other.actor is null or require_other.actor = require_other.me then
    raise exception 'kv:invalid';
  end if;
  if not exists (
    select from actors.actors a where a.actor_id = require_other.actor and a.status = 'active'
  ) then
    raise exception 'kv:not_found';
  end if;
end
$$;

-- Follow at once, no approval. Following again changes nothing. An actor
-- hidden by a block either way reads as not found, so a block isn't revealed.
create function graph.follow(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me(follow.account);
  added integer;
begin
  perform graph.require_other(me, follow.actor);
  if exists (
    select from graph.blocks k
    where (k.blocker_actor_id = me and k.blocked_actor_id = follow.actor)
       or (k.blocker_actor_id = follow.actor and k.blocked_actor_id = me)
  ) then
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

-- Unfollow. Not following is fine. No event: nobody is told.
create function graph.unfollow(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me(unfollow.account);
begin
  delete from graph.follows f
  where f.follower_actor_id = me and f.followee_actor_id = unfollow.actor;
end
$$;

-- Block, and remove follows both ways in the same transaction.
create function graph.block(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me(block.account);
  added integer;
begin
  perform graph.require_other(me, block.actor);

  insert into graph.blocks (blocker_actor_id, blocked_actor_id)
  values (me, block.actor)
  on conflict do nothing;
  get diagnostics added = row_count;

  delete from graph.follows f
  where (f.follower_actor_id = me and f.followee_actor_id = block.actor)
     or (f.follower_actor_id = block.actor and f.followee_actor_id = me);

  -- For moderation and clean-up only; the blocked actor is never notified.
  if added > 0 then
    perform kernel.emit('block.created', jsonb_build_object(
      'blocker_actor_id', me, 'blocked_actor_id', block.actor));
  end if;
end
$$;

-- Unblock. Follows removed by the block stay removed.
create function graph.unblock(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me(unblock.account);
begin
  delete from graph.blocks k
  where k.blocker_actor_id = me and k.blocked_actor_id = unblock.actor;
end
$$;

-- Mute: their posts and replies stop showing to the caller. No event.
create function graph.mute(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me(mute.account);
begin
  perform graph.require_other(me, mute.actor);
  insert into graph.mutes (muter_actor_id, muted_actor_id)
  values (me, mute.actor)
  on conflict do nothing;
end
$$;

create function graph.unmute(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me(unmute.account);
begin
  delete from graph.mutes m
  where m.muter_actor_id = me and m.muted_actor_id = unmute.actor;
end
$$;

-- Reads -----------------------------------------------------------------------------------

-- People who follow `actor` (direction 'followers') or whom `actor` follows
-- ('following'), newest first, as the caller may see them: active actors not
-- hidden from the caller. Nothing when `actor` itself is hidden. Page with the
-- last row's followed_at and actor_id.
create function graph.list_follows(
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
  if list_follows.actor <> me and graph.hidden_between(me, list_follows.actor) then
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

-- The actors the caller blocks, newest first. Active ones only: an actor
-- that left is hidden everywhere anyway.
create function graph.my_blocked(account uuid)
returns table (actor_id uuid, kind text, name text, avatar_media_id uuid, blocked_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select a.actor_id, a.kind, coalesce(m.display_name, p.name), m.avatar_media_id, k.created_at
  from graph.blocks k
  join actors.actors a on a.actor_id = k.blocked_actor_id
  left join actors.member_profiles m on m.actor_id = a.actor_id
  left join actors.pages p on p.actor_id = a.actor_id
  where k.blocker_actor_id = graph.me(my_blocked.account)
    and a.status = 'active'
  order by k.created_at desc, a.actor_id desc
$$;

-- How the caller stands with `actor`, for the follow button and actor menu.
-- `blocking` and `muting` are the caller's own choices; whether the actor
-- blocked the caller is never shown.
create function graph.relationship(account uuid, actor uuid)
returns table (following boolean, followed_by boolean, blocking boolean, muting boolean)
language sql
stable
set search_path = ''
as $$
  with me as (select graph.me(relationship.account) as id)
  select
    graph.follows(me.id, relationship.actor),
    graph.follows(relationship.actor, me.id),
    exists (select from graph.blocks k
            where k.blocker_actor_id = me.id and k.blocked_actor_id = relationship.actor),
    exists (select from graph.mutes m
            where m.muter_actor_id = me.id and m.muted_actor_id = relationship.actor)
  from me
$$;

revoke execute on all functions in schema graph from public, anon, authenticated;
grant execute on all functions in schema graph to service_role;
-- Other modules' RLS and invoker views call these as the member.
grant execute on function graph.follows(uuid, uuid), graph.blocked_between(uuid, uuid),
  graph.hidden_between(uuid, uuid), graph.may_ask_about(uuid) to authenticated;

-- api ---------------------------------------------------------------------------------

-- follow and block are writes that emit. unfollow, unblock, mute and unmute
-- only take something back or stay quiet, so they record no event.
insert into kernel.write_rpcs (object) values
  ('api.follow(uuid)'),
  ('graph.follow(uuid,uuid)'),
  ('api.block(uuid)'),
  ('graph.block(uuid,uuid)')
on conflict do nothing;

create function api.follow(actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform graph.follow(auth.uid(), follow.actor);
end
$$;

create function api.unfollow(actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform graph.unfollow(auth.uid(), unfollow.actor);
end
$$;

create function api.block(actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform graph.block(auth.uid(), block.actor);
end
$$;

create function api.unblock(actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform graph.unblock(auth.uid(), unblock.actor);
end
$$;

create function api.mute(actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform graph.mute(auth.uid(), mute.actor);
end
$$;

create function api.unmute(actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform graph.unmute(auth.uid(), unmute.actor);
end
$$;

create function api.followers(
  actor uuid, cursor_at timestamptz default null, cursor_id uuid default null,
  page_size integer default 30
)
returns table (
  actor_id uuid, kind text, name text, avatar_media_id uuid, followed_at timestamptz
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
  return query select * from graph.list_follows(
    auth.uid(), followers.actor, 'followers', followers.cursor_at, followers.cursor_id,
    followers.page_size);
end
$$;

create function api.following(
  actor uuid, cursor_at timestamptz default null, cursor_id uuid default null,
  page_size integer default 30
)
returns table (
  actor_id uuid, kind text, name text, avatar_media_id uuid, followed_at timestamptz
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
  return query select * from graph.list_follows(
    auth.uid(), following.actor, 'following', following.cursor_at, following.cursor_id,
    following.page_size);
end
$$;

create function api.my_blocked()
returns table (actor_id uuid, kind text, name text, avatar_media_id uuid, blocked_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from graph.my_blocked(auth.uid());
end
$$;

create function api.relationship(actor uuid)
returns table (following boolean, followed_by boolean, blocking boolean, muting boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from graph.relationship(auth.uid(), relationship.actor);
end
$$;

revoke execute on function
  api.follow(uuid), api.unfollow(uuid), api.block(uuid), api.unblock(uuid),
  api.mute(uuid), api.unmute(uuid),
  api.followers(uuid, timestamptz, uuid, integer), api.following(uuid, timestamptz, uuid, integer),
  api.my_blocked(), api.relationship(uuid)
from public, anon, authenticated;
grant execute on function
  api.follow(uuid), api.unfollow(uuid), api.block(uuid), api.unblock(uuid),
  api.mute(uuid), api.unmute(uuid),
  api.followers(uuid, timestamptz, uuid, integer), api.following(uuid, timestamptz, uuid, integer),
  api.my_blocked(), api.relationship(uuid)
to authenticated, service_role;

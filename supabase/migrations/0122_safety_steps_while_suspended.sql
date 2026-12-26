-- 0122 safety steps work while suspended, and on someone who is.
--
-- kernel.invariant_exemptions says that blocking, muting, unfollowing, leaving a group and
-- deleting your own posts and comments must work while a member is suspended. Since 0058 a
-- suspension also changes the account's access state, which these functions asked for, so they
-- refused. (Leaving a chat never asked.)
--
-- * A suspended member can block and mute, undo both, unfollow, leave a group, and delete their
--   own posts and comments. Everyone else is asked for the same as before. An event's post
--   still can't be deleted while the event is on (0096), nor can an owner leave their group.
-- * Anyone can block or mute a member who is suspended or whose account waits for deletion: the
--   block is there when they come back. Following and messaging them still isn't possible.
-- * Reading is unchanged: a suspended member reads nothing others wrote.
-- * The functions are written out from their newest versions (0013, 0018, 0020, 0096,
--   0101); the grants stay.

-- Refuses an account that may not take these steps: as require_participant, but a suspended
-- account may.
create function identity.require_for_safety(account uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select from identity.accounts a
    where a.account_id = require_for_safety.account and a.access_state = 'suspended'
  ) then
    perform identity.require_participant(require_for_safety.account);
  end if;
end
$$;

-- As graph.me, for these steps.
create function graph.me_for_safety(account uuid)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  actor uuid;
begin
  perform identity.require_for_safety(me_for_safety.account);
  actor := actors.actor_of(me_for_safety.account);
  if actor is null then
    raise exception 'kv:not_found';
  end if;
  return actor;
end
$$;

-- As graph.require_other, but the other may be inactive.
create function graph.require_known_other(me uuid, actor uuid)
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
  ) then
    raise exception 'kv:not_found';
  end if;
end
$$;

revoke execute on function
  identity.require_for_safety(uuid), graph.me_for_safety(uuid),
  graph.require_known_other(uuid, uuid)
from public, anon, authenticated;

create or replace function graph.block(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me_for_safety(block.account);
  added integer;
begin
  perform graph.require_known_other(me, block.actor);

  insert into graph.blocks (blocker_actor_id, blocked_actor_id)
  values (me, block.actor)
  on conflict do nothing;
  get diagnostics added = row_count;

  delete from graph.follows f
  where (f.follower_actor_id = me and f.followee_actor_id = block.actor)
     or (f.follower_actor_id = block.actor and f.followee_actor_id = me);

  -- For moderation and clean-up only; the blocked actor is never notified.
  if added > 0 and not exists (
    select from kernel.domain_events e
    where e.created_at > now() - interval '1 day' and e.event_type = 'block.created'
      and e.payload->>'blocker_actor_id' = me::text
      and e.payload->>'blocked_actor_id' = block.actor::text) then
    perform kernel.emit('block.created', jsonb_build_object(
      'blocker_actor_id', me, 'blocked_actor_id', block.actor));
  end if;
end
$$;

create or replace function graph.mute(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me_for_safety(mute.account);
begin
  perform graph.require_known_other(me, mute.actor);
  insert into graph.mutes (muter_actor_id, muted_actor_id)
  values (me, mute.actor)
  on conflict do nothing;
end
$$;

create or replace function graph.unblock(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me_for_safety(unblock.account);
begin
  delete from graph.blocks k
  where k.blocker_actor_id = me and k.blocked_actor_id = unblock.actor;
end
$$;

create or replace function graph.unmute(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me_for_safety(unmute.account);
begin
  delete from graph.mutes m
  where m.muter_actor_id = me and m.muted_actor_id = unmute.actor;
end
$$;

create or replace function graph.unfollow(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me_for_safety(unfollow.account);
begin
  delete from graph.follows f
  where f.follower_actor_id = me and f.followee_actor_id = unfollow.actor;
end
$$;

create or replace function groups.leave(account uuid, "group" uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me_for_safety(leave.account);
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

create or replace function content.delete_post(account uuid, post uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  gone content.posts;
  fn regprocedure;
  subject uuid;
  removable boolean;
begin
  perform identity.require_for_safety(delete_post.account);
  -- An event that is on leaves through events.cancel_event, which tells the people going.
  select t.removable_fn, p.subject_id into fn, subject
  from content.posts p join content.subject_texts t on t.subject_type = p.subject_type
  where p.post_id = delete_post.post and p.account_id = delete_post.account
    and p.state <> 'deleted';
  if fn is not null then
    execute format('select %s($1)', fn::regproc) into removable using subject;
    if not removable then
      raise exception 'kv:invalid';
    end if;
  end if;
  update content.posts p set state = 'deleted', deleted_at = now()
  where p.post_id = delete_post.post and p.account_id = delete_post.account
    and p.state <> 'deleted'
  returning p.* into gone;

  if gone.post_id is not null then
    perform kernel.emit('post.deleted', jsonb_build_object(
      'post_id', gone.post_id, 'author_actor_id', gone.author_actor_id,
      'group_id', gone.group_id));
  elsif not exists (
    select from content.posts p
    where p.post_id = delete_post.post and p.account_id = delete_post.account
  ) then
    raise exception 'kv:not_found';
  end if;
end
$$;

create or replace function content.delete_comment(account uuid, comment uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  gone content.comments;
begin
  perform identity.require_for_safety(delete_comment.account);
  update content.comments c set state = 'deleted', deleted_at = now()
  where c.comment_id = delete_comment.comment and c.account_id = delete_comment.account
    and c.state <> 'deleted'
  returning c.* into gone;

  if gone.comment_id is not null then
    perform kernel.emit('comment.deleted', jsonb_build_object(
      'comment_id', gone.comment_id, 'post_id', gone.post_id,
      'author_actor_id', gone.author_actor_id));
  elsif not exists (
    select from content.comments c
    where c.comment_id = delete_comment.comment and c.account_id = delete_comment.account
  ) then
    raise exception 'kv:not_found';
  end if;
end
$$;

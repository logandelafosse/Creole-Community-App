-- 0039 group chats (K68, database part): a few members plan together.
--
-- create_group_chat(actor_ids, title): the caller and at least two other
-- members, at most messaging.group_chat_max people in all (the caller
-- counted). Above the limit: kv:group_chat_too_large, with the limit in the
-- error's detail ({"max": n}); api.group_chat_max() gives it to the app. A
-- group chat has a title (1 to 80 characters), no organizer and no visibility
-- setting.
--
-- Adding (at creation or later with add_to_group_chat) applies the rules of a
-- direct message between the adder and the added member, as a new
-- conversation (messaging.refusal): a block either way, the added member's
-- policy (`following` means they follow the adder), a hidden profile, a page;
-- and the adder's own policy `nobody` (messages_off). One code,
-- not_accepting_messages, so a block is never revealed. A refusal creates and
-- emits nothing. Any current participant may add; nobody can be removed by
-- another (a group chat has no organizer).
--
-- Writing in a group chat: admit first, then any current participant, unless
-- their own policy is `nobody` (messages_off, as for direct messages). The
-- recipients' policies were checked when each was added, not on every message.
--
-- Reading: messaging.visible_to now also hides, in group chats only, (1) a
-- message between two participants with a block either way, so the blocker
-- and the blocked never see each other's messages, and (2) messages from
-- before the viewer joined. Lists, unread counts, mark_read, report snapshots
-- and the inbox broadcast (messaging.channel_events) all go through it.
--
-- Leaving (leave_conversation, group chats only): the caller stops reading
-- and receiving the chat. When one participant is left, the chat is closed:
-- it takes no messages and no members (kv:conversation_closed) and stays
-- readable for the one left. Leaving takes something back, so it skips admit,
-- like groups.leave, but emits conversation.left (the closing is a state
-- change). Leaving a direct conversation is kv:invalid.
--
-- Events (ids only): conversation.opened (kind group_chat, with the other
-- participants' actor ids), conversation.participant_added, conversation.left
-- (with closed), and message.sent, whose recipients now leave out any
-- participant with a block either way with the sender.

insert into kernel.config (key, value) values
  -- People in a group chat, the creator counted. Placeholder until Logan
  -- decides (Decision K40).
  ('messaging.group_chat_max', '10')
on conflict (key) do nothing;

-- The configured limit, or 10 when the setting is missing or not a count.
create function messaging.group_chat_max()
returns integer
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select v::integer from (select kernel.config('messaging.group_chat_max') #>> '{}' as v) c
     where v ~ '^[0-9]{1,4}$' and v::integer >= 3),
    10)
$$;

-- Refuse with the limit in the detail when `people` don't fit.
create function messaging.require_room(people integer)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  max integer := messaging.group_chat_max();
begin
  if require_room.people > max then
    raise exception 'kv:group_chat_too_large' using detail = jsonb_build_object('max', max)::text;
  end if;
end
$$;

-- See the header: in a group chat, hide messages across a block and from
-- before the viewer joined.
create or replace function messaging.visible_to(viewer uuid, m messaging.messages)
returns boolean
language sql
stable
set search_path = ''
as $$
  select (m).sender_actor_id = visible_to.viewer
      or ((m).state = 'sent'
          and not moderation.is_hidden('message', (m).message_id)
          and not moderation.is_hidden('profile', (m).sender_actor_id)
          and exists (select from actors.actors a
                      where a.actor_id = (m).sender_actor_id and a.status = 'active')
          and not exists (
            select from messaging.conversations c
            left join messaging.participants p
              on p.conversation_id = c.conversation_id and p.actor_id = visible_to.viewer
            where c.conversation_id = (m).conversation_id and c.kind = 'group_chat'
              and ((m).created_at < p.joined_at
                   or coalesce(graph.blocked_between(visible_to.viewer, (m).sender_actor_id),
                               false))))
$$;

-- Writes -----------------------------------------------------------------------------

create function messaging.create_group_chat(account uuid, actor_ids uuid[], title text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(create_group_chat.account);
  clean text := nullif(btrim(create_group_chat.title), '');
  others uuid[];
  other uuid;
  problem text;
  convo uuid;
begin
  -- A title the word filter would hold can't be held for review here.
  if moderation.require(moderation.admit('message', clean)) = 'hold' then
    raise exception 'kv:blocked_term';
  end if;
  others := array(select distinct x from unnest(create_group_chat.actor_ids) x
                  where x is not null and x is distinct from me order by x);
  if me is null or clean is null or length(clean) > 80 or cardinality(others) < 2 then
    raise exception 'kv:invalid';
  end if;
  perform messaging.require_room(cardinality(others) + 1);
  foreach other in array others loop
    problem := messaging.refusal(me, other, null);
    if problem is not null then
      raise exception 'kv:%', problem;
    end if;
  end loop;

  insert into messaging.conversations (kind, title) values ('group_chat', clean)
  returning conversation_id into convo;
  insert into messaging.participants (conversation_id, actor_id, joined_at)
  select convo, x, clock_timestamp() from unnest(others || me) x;

  perform kernel.emit('conversation.opened', jsonb_build_object(
    'conversation_id', convo, 'kind', 'group_chat', 'opener_actor_id', me,
    'participant_actor_ids', to_jsonb(others)));
  return convo;
end
$$;

-- Add `actor` to a group chat the caller takes part in. Adding a current
-- participant changes nothing; someone who left comes back.
create function messaging.add_to_group_chat(account uuid, conversation uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(add_to_group_chat.account);
  convo messaging.conversations;
  problem text;
begin
  perform moderation.require(moderation.admit('message'));
  -- Lock the chat so two adds can't both take the last place.
  select c.* into convo from messaging.conversations c
  where c.conversation_id = add_to_group_chat.conversation and c.kind = 'group_chat'
    and messaging.is_participant(me, c.conversation_id)
  for update;
  if convo.conversation_id is null then
    raise exception 'kv:not_found';
  elsif convo.state <> 'active' then
    raise exception 'kv:conversation_closed';
  elsif messaging.is_participant(add_to_group_chat.actor, convo.conversation_id) then
    return;
  end if;
  problem := messaging.refusal(me, add_to_group_chat.actor, null);
  if problem is not null then
    raise exception 'kv:%', problem;
  end if;
  perform messaging.require_room(1 + (
    select count(*)::integer from messaging.participants p
    where p.conversation_id = convo.conversation_id and p.left_at is null));

  insert into messaging.participants as p (conversation_id, actor_id, joined_at)
  values (convo.conversation_id, add_to_group_chat.actor, clock_timestamp())
  on conflict (conversation_id, actor_id) do update
    set joined_at = excluded.joined_at, left_at = null;

  perform kernel.emit('conversation.participant_added', jsonb_build_object(
    'conversation_id', convo.conversation_id, 'actor_id', add_to_group_chat.actor,
    'added_by_actor_id', me));
end
$$;

-- Leave a group chat; close it when one participant is left.
create function messaging.leave_conversation(account uuid, conversation uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(leave_conversation.account);
  convo messaging.conversations;
  closing boolean;
begin
  select c.* into convo from messaging.conversations c
  where c.conversation_id = leave_conversation.conversation
    and messaging.is_participant(me, c.conversation_id)
  for update;
  if convo.conversation_id is null then
    raise exception 'kv:not_found';
  elsif convo.kind <> 'group_chat' then
    raise exception 'kv:invalid';
  end if;

  update messaging.participants p set left_at = now()
  where p.conversation_id = convo.conversation_id and p.actor_id = me;
  closing := convo.state = 'active' and (
    select count(*) from messaging.participants p
    where p.conversation_id = convo.conversation_id and p.left_at is null) <= 1;
  if closing then
    update messaging.conversations c set state = 'closed'
    where c.conversation_id = convo.conversation_id;
  end if;

  perform kernel.emit('conversation.left', jsonb_build_object(
    'conversation_id', convo.conversation_id, 'actor_id', me, 'closed', closing));
end
$$;

-- send, as in 0036, plus group chats (see the header) and recipients that
-- leave out a block either way with the sender.
create or replace function messaging.send(account uuid, conversation uuid, body text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(send.account);
  clean text := nullif(btrim(send.body), '');
  convo messaging.conversations;
  other uuid;
  new_state text;
  new_id uuid;
begin
  select c.* into convo from messaging.conversations c
  where c.conversation_id = send.conversation and messaging.is_participant(me, c.conversation_id);

  if convo.kind = 'group_chat' then
    new_state := case moderation.require(moderation.admit('message', clean))
      when 'hold' then 'held' else 'sent' end;
    if convo.state <> 'active' then
      raise exception 'kv:conversation_closed';
    elsif messaging.policy_of(me) = 'nobody' then
      raise exception 'kv:messages_off';
    end if;
  else
    select p.actor_id into other from messaging.participants p
    where p.conversation_id = convo.conversation_id and convo.state = 'active'
      and p.actor_id <> me and p.left_at is null;
    -- admit first; a non-participant has no recipient, so not_found.
    new_state := case messaging.may_send(
        me, other, convo.conversation_id, moderation.admit('message', clean))
      when 'hold' then 'held' else 'sent' end;
  end if;
  if clean is null then
    raise exception 'kv:invalid';
  end if;

  insert into messaging.messages (conversation_id, sender_actor_id, text, state)
  values (convo.conversation_id, me, clean, new_state)
  returning message_id into new_id;

  perform kernel.emit('message.sent', jsonb_build_object(
    'message_id', new_id, 'conversation_id', convo.conversation_id,
    'sender_actor_id', me, 'state', new_state,
    'recipients', case when new_state = 'sent' then (
      select coalesce(jsonb_agg(jsonb_build_object('account', a.account_id, 'role', 'participant')
                                order by a.account_id), '[]'::jsonb)
      from messaging.participants p
      join actors.actors a on a.actor_id = p.actor_id and a.account_id is not null
      where p.conversation_id = convo.conversation_id and p.actor_id <> me and p.left_at is null
        and not coalesce(graph.blocked_between(p.actor_id, me), false))
    else '[]'::jsonb end));
  return new_id;
exception
  when check_violation then
    raise exception 'kv:invalid';
end
$$;

-- Reads ------------------------------------------------------------------------------

-- list_conversations gains group chats: their title and whether they are
-- closed. A group chat row has no other member (other_* null). The return type
-- changes, so the function and its wrapper are made again.
drop function api.list_conversations(timestamptz, uuid);
drop function messaging.list_conversations(uuid, timestamptz, uuid);

create function messaging.list_conversations(account uuid, cursor_at timestamptz, cursor_id uuid)
returns table (
  conversation_id uuid, kind text, other_actor_id uuid, other_name text,
  other_avatar_media_id uuid, last_message_id uuid, last_sender_actor_id uuid,
  last_text text, last_at timestamptz, unread_count integer, title text, closed boolean
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  me uuid := graph.me(list_conversations.account);
begin
  if (list_conversations.cursor_at is null) <> (list_conversations.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;

  return query
  select c.conversation_id, c.kind, o.actor_id,
    case when not moderation.is_hidden('profile', o.actor_id) then mp.display_name end,
    case when not moderation.is_hidden('profile', o.actor_id) then mp.avatar_media_id end,
    l.message_id, l.sender_actor_id, l.text, l.created_at,
    (select count(*)::integer from messaging.messages u
     left join messaging.messages r on r.message_id = rc.last_read_message_id
     where u.conversation_id = c.conversation_id and u.sender_actor_id <> me
       and messaging.visible_to(me, u)
       and (r.message_id is null or (u.created_at, u.message_id) > (r.created_at, r.message_id))),
    c.title, c.state = 'closed'
  from messaging.participants mine
  join messaging.conversations c on c.conversation_id = mine.conversation_id
  left join lateral (
    select p.actor_id from messaging.participants p
    join actors.actors oa on oa.actor_id = p.actor_id and oa.status = 'active'
    where c.kind = 'direct' and p.conversation_id = c.conversation_id and p.actor_id <> me) o
    on true
  left join actors.member_profiles mp on mp.actor_id = o.actor_id
  cross join lateral (
    select m.* from messaging.messages m
    where m.conversation_id = c.conversation_id and messaging.visible_to(me, m)
    order by m.created_at desc, m.message_id desc limit 1) l
  left join messaging.read_cursors rc
    on rc.conversation_id = c.conversation_id and rc.actor_id = me
  where mine.actor_id = me and mine.left_at is null
    and (c.kind = 'group_chat' or o.actor_id is not null)
    and (list_conversations.cursor_at is null
         or (l.created_at, l.message_id)
            < (list_conversations.cursor_at, list_conversations.cursor_id))
  order by l.created_at desc, l.message_id desc
  limit 20;
end
$$;

revoke execute on all functions in schema messaging from public, anon, authenticated;
grant execute on all functions in schema messaging to service_role;
-- 0037 left ensure_realtime_policy to the owner; the blanket grant gave it back.
revoke execute on function messaging.ensure_realtime_policy() from service_role;
-- 0037's realtime join check, which the revoke above took back.
grant execute on function messaging.may_join(text) to authenticated;

-- api ---------------------------------------------------------------------------------

insert into kernel.write_rpcs (object) values
  ('api.create_group_chat(uuid[],text)'),
  ('messaging.create_group_chat(uuid,uuid[],text)'),
  ('api.add_to_group_chat(uuid,uuid)'),
  ('messaging.add_to_group_chat(uuid,uuid,uuid)')
on conflict do nothing;

create function api.create_group_chat(actor_ids uuid[], title text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return messaging.create_group_chat(
    auth.uid(), create_group_chat.actor_ids, create_group_chat.title);
end
$$;

create function api.add_to_group_chat(conversation uuid, actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform messaging.add_to_group_chat(
    auth.uid(), add_to_group_chat.conversation, add_to_group_chat.actor);
end
$$;

create function api.leave_conversation(conversation uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform messaging.leave_conversation(auth.uid(), leave_conversation.conversation);
end
$$;

create function api.group_chat_max()
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform identity.require_participant(auth.uid());
  return messaging.group_chat_max();
end
$$;

create function api.list_conversations(
  cursor_at timestamptz default null, cursor_id uuid default null
)
returns table (
  conversation_id uuid, kind text, other_actor_id uuid, other_name text,
  other_avatar_media_id uuid, last_message_id uuid, last_sender_actor_id uuid,
  last_text text, last_at timestamptz, unread_count integer, title text, closed boolean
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
  return query select * from messaging.list_conversations(
    auth.uid(), list_conversations.cursor_at, list_conversations.cursor_id);
end
$$;

revoke execute on function
  api.create_group_chat(uuid[], text), api.add_to_group_chat(uuid, uuid),
  api.leave_conversation(uuid), api.group_chat_max(), api.list_conversations(timestamptz, uuid)
from public, anon, authenticated;
grant execute on function
  api.create_group_chat(uuid[], text), api.add_to_group_chat(uuid, uuid),
  api.leave_conversation(uuid), api.group_chat_max(), api.list_conversations(timestamptz, uuid)
to authenticated, service_role;

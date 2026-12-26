-- 0130 who is in a group chat.
--
-- 1. api.group_chat_people(conversation): the people in a group chat, for
--    those people. A hidden profile (moderation) keeps its row without a name
--    or picture, except to its owner; an inactive member is left out; so is
--    someone with a block either way with the caller, whose messages the
--    caller doesn't see and who doesn't see the caller's
--    (messaging.visible_to). Someone the caller muted stays: a mute hides
--    nothing in a conversation. A direct conversation is kv:invalid.
-- 2. Only the member who made the chat may add people (participants.creator).
--    Another participant gets kv:forbidden. Once the maker has left, nobody
--    can: the people in it stay as they are, and anyone can start a new chat.
-- 3. A person who left is not put back: adding them is
--    kv:not_accepting_messages, the one code for everyone I may not add.
-- 4. list_conversations lists a group chat for its people from the moment
--    they are in it, not from the first message they can see. Such a row has
--    no last message, and its last_at is when the caller joined. The next
--    page carries on from last_at and last_message_id, or conversation_id
--    where there is no message.

alter table messaging.participants add column creator boolean not null default false;
comment on column messaging.participants.creator is
  'Made this group chat, so may add people to it while still in it. False in a direct conversation.';

-- Chats made before this column: their event names who opened them.
update messaging.participants p set creator = true
from kernel.domain_events e
where e.event_type = 'conversation.opened' and e.payload->>'kind' = 'group_chat'
  and p.conversation_id = (e.payload->>'conversation_id')::uuid
  and p.actor_id = (e.payload->>'opener_actor_id')::uuid;

-- Writes -----------------------------------------------------------------------------

-- As 0039, noting who made the chat.
create or replace function messaging.create_group_chat(account uuid, actor_ids uuid[], title text)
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
  insert into messaging.participants (conversation_id, actor_id, joined_at, creator)
  select convo, x, clock_timestamp(), x = me from unnest(others || me) x;

  perform kernel.emit('conversation.opened', jsonb_build_object(
    'conversation_id', convo, 'kind', 'group_chat', 'opener_actor_id', me,
    'participant_actor_ids', to_jsonb(others)));
  return convo;
end
$$;

-- As 0039, for the member who made the chat only, and never for someone who
-- left it. Adding a current participant changes nothing.
create or replace function messaging.add_to_group_chat(account uuid, conversation uuid, actor uuid)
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
  elsif not exists (
    select from messaging.participants p
    where p.conversation_id = convo.conversation_id and p.actor_id = me and p.creator
  ) then
    raise exception 'kv:forbidden';
  elsif messaging.is_participant(add_to_group_chat.actor, convo.conversation_id) then
    return;
  elsif exists (
    select from messaging.participants p
    where p.conversation_id = convo.conversation_id and p.actor_id = add_to_group_chat.actor
  ) then
    raise exception 'kv:not_accepting_messages';
  end if;
  problem := messaging.refusal(me, add_to_group_chat.actor, null);
  if problem is not null then
    raise exception 'kv:%', problem;
  end if;
  perform messaging.require_room(1 + (
    select count(*)::integer from messaging.participants p
    where p.conversation_id = convo.conversation_id and p.left_at is null));

  insert into messaging.participants (conversation_id, actor_id, joined_at)
  values (convo.conversation_id, add_to_group_chat.actor, clock_timestamp());

  perform kernel.emit('conversation.participant_added', jsonb_build_object(
    'conversation_id', convo.conversation_id, 'actor_id', add_to_group_chat.actor,
    'added_by_actor_id', me));
end
$$;

-- Reads ------------------------------------------------------------------------------

-- The people in a group chat the caller takes part in, by name; those without
-- a name to show come last. See the header for who is left out.
create function messaging.group_chat_people(account uuid, conversation uuid)
returns table (actor_id uuid, name text, avatar_media_id uuid, me boolean)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  viewer uuid := graph.me(group_chat_people.account);
  kind text;
begin
  select c.kind into kind from messaging.conversations c
  where c.conversation_id = group_chat_people.conversation
    and messaging.is_participant(viewer, c.conversation_id);
  if kind is null then
    raise exception 'kv:not_found';
  elsif kind <> 'group_chat' then
    raise exception 'kv:invalid';
  end if;

  return query
  select p.actor_id, case when s.shown then mp.display_name end,
    case when s.shown then mp.avatar_media_id end, p.actor_id = viewer
  from messaging.participants p
  join actors.actors a on a.actor_id = p.actor_id and a.status = 'active'
  left join actors.member_profiles mp on mp.actor_id = p.actor_id
  cross join lateral (
    select p.actor_id = viewer or not moderation.is_hidden('profile', p.actor_id) as shown) s
  where p.conversation_id = group_chat_people.conversation and p.left_at is null
    and (p.actor_id = viewer or not graph.blocked_between(viewer, p.actor_id))
  order by case when s.shown then kernel.normalize(mp.display_name) end nulls last, p.actor_id;
end
$$;

-- As 0073, but a group chat with no message the caller can see has a row too
-- (see the header).
create or replace function messaging.list_conversations(account uuid, cursor_at timestamptz, cursor_id uuid)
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
    l.message_id, l.sender_actor_id, l.text, place.at,
    (select count(*)::integer from messaging.messages u
     where u.conversation_id = c.conversation_id and u.sender_actor_id <> me
       and messaging.visible_to(me, u)
       and (u.created_at, u.message_id)
           > (coalesce(rm.created_at, '-infinity'), coalesce(rm.message_id, '00000000-0000-0000-0000-000000000000'))),
    c.title, c.state = 'closed'
  from messaging.participants mine
  join messaging.conversations c on c.conversation_id = mine.conversation_id
  left join lateral (
    select p.actor_id from messaging.participants p
    join actors.actors oa on oa.actor_id = p.actor_id and oa.status = 'active'
    where c.kind = 'direct' and p.conversation_id = c.conversation_id and p.actor_id <> me) o
    on true
  left join actors.member_profiles mp on mp.actor_id = o.actor_id
  left join lateral (
    select m.* from messaging.messages m
    where m.conversation_id = c.conversation_id and messaging.visible_to(me, m)
    order by m.created_at desc, m.message_id desc limit 1) l
    on true
  cross join lateral (
    select coalesce(l.created_at, mine.joined_at) as at,
      coalesce(l.message_id, c.conversation_id) as id) place
  left join messaging.read_cursors rc
    on rc.conversation_id = c.conversation_id and rc.actor_id = me
  left join messaging.messages rm on rm.message_id = rc.last_read_message_id
  where mine.actor_id = me and mine.left_at is null
    and (c.kind = 'group_chat' or (o.actor_id is not null and l.message_id is not null))
    and (list_conversations.cursor_at is null
         or (place.at, place.id) < (list_conversations.cursor_at, list_conversations.cursor_id))
  order by place.at desc, place.id desc
  limit 20;
end
$$;

revoke execute on function messaging.group_chat_people(uuid, uuid)
  from public, anon, authenticated;
grant execute on function messaging.group_chat_people(uuid, uuid) to service_role;

-- api ---------------------------------------------------------------------------------

create function api.group_chat_people(conversation uuid)
returns table (actor_id uuid, name text, avatar_media_id uuid, me boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from messaging.group_chat_people(
    auth.uid(), group_chat_people.conversation);
end
$$;

revoke execute on function api.group_chat_people(uuid) from public, anon, authenticated;
grant execute on function api.group_chat_people(uuid) to authenticated, service_role;

-- 0036 messaging (K64): direct messages between two members, on the
-- recipient's terms.
--
-- messaging.may_send is the one gate for opening and writing in a direct
-- conversation: (1) moderation.admit('message', text), passed in by the caller
-- so it runs first; (2) a block either way; (3) recipient policy `nobody`;
-- (4) policy `following`: the recipient follows the sender or already wrote in
-- this conversation; (5) `everyone`. Steps 2 to 4 give one code,
-- not_accepting_messages, so a block is never revealed. A refusal raises, so
-- it creates nothing and emits nothing. Decision K65 defaults (no to both in
-- v1) live in messaging.refusal: a member with policy `nobody` can't start a
-- conversation (messages_off), and pages take no part.
--
-- Only participants read a conversation; tables have no member grants. A held
-- message (word filter) shows only to its sender and notifies nobody. Subject
-- type `message`: evidence is the message and the five before it (Decision
-- K69 default). Messages are never screened by the outside provider (spec
-- D11): `message` is not in moderation.screening_types, and dispatch-events
-- routes message.sent to notifications only. Group chats come with K68.

insert into kernel.config (key, value) values
  -- The policy of a member who hasn't chosen one. Placeholder until Logan decides.
  ('messaging.default_policy', '"everyone"')
on conflict (key) do nothing;

create schema if not exists messaging;
revoke all on schema messaging from public, anon, authenticated;
grant usage on schema messaging to service_role;

alter default privileges in schema messaging revoke execute on functions from public;
alter default privileges in schema messaging revoke execute on functions from anon, authenticated;

-- Tables ---------------------------------------------------------------------------

create table messaging.conversations (
  conversation_id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('direct', 'group_chat')),
  title text check (length(btrim(title)) between 1 and 80),
  state text not null default 'active' check (state in ('active', 'closed')),
  -- Direct only: the two actor ids, sorted, so a pair has one conversation.
  direct_pair uuid[] check (cardinality(direct_pair) = 2),
  created_at timestamptz not null default now(),
  check ((kind = 'direct') = (direct_pair is not null)),
  check (kind = 'group_chat' or title is null)
);
create unique index conversations_direct_pair
  on messaging.conversations (direct_pair) where kind = 'direct';

create table messaging.participants (
  conversation_id uuid not null references messaging.conversations (conversation_id)
    on delete cascade,
  actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  primary key (conversation_id, actor_id)
);
create index participants_actor on messaging.participants (actor_id) where left_at is null;

create table messaging.messages (
  message_id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references messaging.conversations (conversation_id)
    on delete cascade,
  sender_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  text text not null check (length(text) between 1 and 2000),
  state text not null default 'sent' check (state in ('sent', 'held')),
  -- clock_timestamp keeps messages in the order they were written.
  created_at timestamptz not null default clock_timestamp()
);
create index messages_conversation
  on messaging.messages (conversation_id, created_at desc, message_id desc);
create index messages_sender on messaging.messages (sender_actor_id);

create table messaging.read_cursors (
  conversation_id uuid not null,
  actor_id uuid not null,
  last_read_message_id uuid not null references messaging.messages (message_id)
    on delete cascade,
  updated_at timestamptz not null default now(),
  primary key (conversation_id, actor_id),
  foreign key (conversation_id, actor_id)
    references messaging.participants (conversation_id, actor_id) on delete cascade
);

create table messaging.message_policies (
  actor_id uuid primary key references actors.actors (actor_id) on delete cascade,
  policy text not null check (policy in ('everyone', 'following', 'nobody')),
  updated_at timestamptz not null default now()
);

alter table messaging.conversations enable row level security;
alter table messaging.participants enable row level security;
alter table messaging.messages enable row level security;
alter table messaging.read_cursors enable row level security;
alter table messaging.message_policies enable row level security;

revoke all on all tables in schema messaging from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema messaging to service_role;

-- Rules ------------------------------------------------------------------------------

-- The actor's policy, or the community default.
create function messaging.policy_of(actor uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select p.policy from messaging.message_policies p where p.actor_id = policy_of.actor),
    (select d from (select kernel.config('messaging.default_policy') #>> '{}' as d) c
     where d in ('everyone', 'following', 'nobody')),
    'everyone')
$$;

-- The direct conversation between two actors, or null.
create function messaging.direct_between(a uuid, b uuid)
returns uuid
language sql
stable
set search_path = ''
as $$
  select c.conversation_id from messaging.conversations c
  where c.kind = 'direct'
    and c.direct_pair = array[least(direct_between.a, direct_between.b),
                              greatest(direct_between.a, direct_between.b)]
$$;

-- A message `viewer` may see, once they are a participant: sent (or their own
-- held one), not hidden by a moderator, from an active sender whose profile
-- isn't hidden.
create function messaging.visible_to(viewer uuid, m messaging.messages)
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
                      where a.actor_id = (m).sender_actor_id and a.status = 'active'))
$$;

create function messaging.is_participant(actor uuid, conversation uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select from messaging.participants p
    where p.conversation_id = is_participant.conversation and p.actor_id = is_participant.actor
      and p.left_at is null)
$$;

-- Steps 2 to 5 of may_send and the K65 defaults, with no side effects, so
-- can_message (a read) asks the same question. Null when `sender` may write to
-- `recipient` in `conversation` (null for a new one), else the reason code.
create function messaging.refusal(sender uuid, recipient uuid, conversation uuid)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  recipient_kind text;
  recipient_wrote boolean;
  policy text;
begin
  select a.kind into recipient_kind from actors.actors a
  where a.actor_id = refusal.recipient and a.status = 'active';
  if sender is null or recipient_kind is null then
    return 'not_found';
  elsif refusal.sender = refusal.recipient then
    return 'invalid';
  end if;
  recipient_wrote := refusal.conversation is not null and exists (
    select from messaging.messages m
    where m.conversation_id = refusal.conversation and m.sender_actor_id = refusal.recipient
      and m.state = 'sent');

  -- K65: with policy nobody, no one could answer, so the member can't start.
  if messaging.policy_of(refusal.sender) = 'nobody' and not recipient_wrote then
    return 'messages_off';
  end if;
  -- K65: pages take no part; a hidden profile reads the same.
  if recipient_kind <> 'member' or moderation.is_hidden('profile', refusal.recipient) then
    return 'not_accepting_messages';
  end if;
  if coalesce(graph.blocked_between(refusal.sender, refusal.recipient), true) then
    return 'not_accepting_messages';
  end if;
  policy := messaging.policy_of(refusal.recipient);
  if policy = 'nobody'
     or (policy = 'following'
         and not graph.follows(refusal.recipient, refusal.sender) and not recipient_wrote) then
    return 'not_accepting_messages';
  end if;
  return null;
end
$$;

-- The gate for opening and writing in a direct conversation. `gate` is
-- moderation.admit('message', text), evaluated by the caller as the argument,
-- so it runs first; then the rules. Raises kv:<code> on refusal, else gives
-- admit's decision ('allow' or 'hold').
create function messaging.may_send(
  sender uuid, recipient uuid, conversation uuid, gate moderation.admission
)
returns text
language plpgsql
set search_path = ''
as $$
declare
  decision text := moderation.require(may_send.gate);
  problem text := messaging.refusal(may_send.sender, may_send.recipient, may_send.conversation);
begin
  if problem is not null then
    raise exception 'kv:%', problem;
  end if;
  return decision;
end
$$;

-- Writes -----------------------------------------------------------------------------

-- The direct conversation with `actor`, opened if new. Opening an existing
-- one passes the same gate, so a refused sender learns nothing new.
create function messaging.open_direct(account uuid, actor uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(open_direct.account);
  convo uuid := messaging.direct_between(me, open_direct.actor);
begin
  perform messaging.may_send(me, open_direct.actor, convo, moderation.admit('message'));
  if convo is not null then
    return convo;
  end if;

  insert into messaging.conversations (kind, direct_pair)
  values ('direct', array[least(me, open_direct.actor), greatest(me, open_direct.actor)])
  on conflict (direct_pair) where kind = 'direct' do nothing
  returning conversation_id into convo;
  if convo is null then
    -- The other member opened it at the same moment.
    return messaging.direct_between(me, open_direct.actor);
  end if;
  insert into messaging.participants (conversation_id, actor_id)
  values (convo, me), (convo, open_direct.actor);

  -- Nobody is told of an empty conversation; message.sent tells the recipient.
  perform kernel.emit('conversation.opened', jsonb_build_object(
    'conversation_id', convo, 'kind', 'direct', 'opener_actor_id', me));
  return convo;
end
$$;

-- Write in a direct conversation the caller takes part in.
create function messaging.send(account uuid, conversation uuid, body text)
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
  where c.conversation_id = send.conversation and c.state = 'active'
    and messaging.is_participant(me, c.conversation_id);
  select p.actor_id into other from messaging.participants p
  where p.conversation_id = convo.conversation_id and p.actor_id <> me and p.left_at is null;

  -- admit first; a non-participant has no recipient, so not_found.
  new_state := case messaging.may_send(
      me, other, convo.conversation_id, moderation.admit('message', clean))
    when 'hold' then 'held' else 'sent' end;
  if convo.kind <> 'direct' then
    raise exception 'kv:invalid' using detail = 'group chats come with K68';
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
      where p.conversation_id = convo.conversation_id and p.actor_id <> me and p.left_at is null)
    else '[]'::jsonb end));
  return new_id;
exception
  when check_violation then
    raise exception 'kv:invalid';
end
$$;

-- Move the caller's read cursor forward to `up_to`, a message they can see in
-- the conversation. Never moves it back. Personal state: no admit, no event.
create function messaging.mark_read(account uuid, conversation uuid, up_to uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me(mark_read.account);
  target messaging.messages;
begin
  select m.* into target from messaging.messages m
  where m.message_id = mark_read.up_to and m.conversation_id = mark_read.conversation
    and messaging.is_participant(me, m.conversation_id) and messaging.visible_to(me, m);
  if target.message_id is null then
    raise exception 'kv:not_found';
  end if;

  insert into messaging.read_cursors as r (conversation_id, actor_id, last_read_message_id)
  values (target.conversation_id, me, target.message_id)
  on conflict (conversation_id, actor_id) do update
    set last_read_message_id = excluded.last_read_message_id, updated_at = now()
    where (select (o.created_at, o.message_id) < (target.created_at, target.message_id)
           from messaging.messages o where o.message_id = r.last_read_message_id);
end
$$;

-- Set who may message the caller. Closing the inbox is a safety step, like a
-- block, so a suspended or rate-limited member may always tighten it; opening
-- it up passes admit as a profile change.
create function messaging.set_message_policy(account uuid, policy text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me(set_message_policy.account);
  levels constant text[] := array['nobody', 'following', 'everyone'];
  was text := messaging.policy_of(me);
begin
  if set_message_policy.policy is null or not set_message_policy.policy = any (levels) then
    raise exception 'kv:invalid';
  end if;
  if array_position(levels, set_message_policy.policy) > array_position(levels, was) then
    perform moderation.require(moderation.admit('profile'));
  end if;

  insert into messaging.message_policies as p (actor_id, policy)
  values (me, set_message_policy.policy)
  on conflict (actor_id) do update set policy = excluded.policy, updated_at = now()
  where p.policy <> excluded.policy;

  if set_message_policy.policy <> was then
    perform kernel.emit('message_policy.changed', jsonb_build_object(
      'actor_id', me, 'policy', set_message_policy.policy));
  end if;
end
$$;

-- Reads ------------------------------------------------------------------------------

create function messaging.get_message_policy(account uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select messaging.policy_of(graph.me(get_message_policy.account))
$$;

-- Whether the caller may write to `actor` now: the rules of may_send without
-- admit (which counts writes), for the Message button.
create function messaging.can_message(account uuid, actor uuid)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := graph.me(can_message.account);
begin
  return messaging.refusal(
    me, can_message.actor, messaging.direct_between(me, can_message.actor)) is null;
end
$$;

-- The caller's conversations with at least one message they can see, latest
-- message first, 20 to a page, each with the other member and the unread
-- count. Page with the last row's last_at and last_message_id.
create function messaging.list_conversations(account uuid, cursor_at timestamptz, cursor_id uuid)
returns table (
  conversation_id uuid, kind text, other_actor_id uuid, other_name text,
  other_avatar_media_id uuid, last_message_id uuid, last_sender_actor_id uuid,
  last_text text, last_at timestamptz, unread_count integer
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
       and (r.message_id is null or (u.created_at, u.message_id) > (r.created_at, r.message_id)))
  from messaging.participants mine
  join messaging.conversations c on c.conversation_id = mine.conversation_id
  join messaging.participants o on o.conversation_id = c.conversation_id and o.actor_id <> me
  join actors.actors oa on oa.actor_id = o.actor_id and oa.status = 'active'
  left join actors.member_profiles mp on mp.actor_id = o.actor_id
  cross join lateral (
    select m.* from messaging.messages m
    where m.conversation_id = c.conversation_id and messaging.visible_to(me, m)
    order by m.created_at desc, m.message_id desc limit 1) l
  left join messaging.read_cursors rc
    on rc.conversation_id = c.conversation_id and rc.actor_id = me
  where mine.actor_id = me and mine.left_at is null and c.kind = 'direct'
    and (list_conversations.cursor_at is null
         or (l.created_at, l.message_id)
            < (list_conversations.cursor_at, list_conversations.cursor_id))
  order by l.created_at desc, l.message_id desc
  limit 20;
end
$$;

-- Messages in a conversation the caller takes part in, newest first, 30 to a
-- page. Page with the last row's created_at and message_id.
create function messaging.list_messages(
  account uuid, conversation uuid, cursor_at timestamptz, cursor_id uuid
)
returns table (
  message_id uuid, sender_actor_id uuid, text text, state text, created_at timestamptz,
  mine boolean
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  me uuid := graph.me(list_messages.account);
begin
  if not messaging.is_participant(me, list_messages.conversation) then
    raise exception 'kv:not_found';
  end if;
  if (list_messages.cursor_at is null) <> (list_messages.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;

  return query
  select m.message_id, m.sender_actor_id, m.text, m.state, m.created_at, m.sender_actor_id = me
  from messaging.messages m
  where m.conversation_id = list_messages.conversation and messaging.visible_to(me, m)
    and (list_messages.cursor_at is null
         or (m.created_at, m.message_id) < (list_messages.cursor_at, list_messages.cursor_id))
  order by m.created_at desc, m.message_id desc
  limit 30;
end
$$;

-- The message subject type --------------------------------------------------------

-- The message and the five before it in its conversation, oldest first
-- (Decision K69 default). Null when it's gone, or when a member asks about one
-- they can't see.
create function messaging.message_snapshot(subject_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  viewer uuid := actors.actor_of(auth.uid());
  target messaging.messages;
begin
  select m.* into target from messaging.messages m where m.message_id = message_snapshot.subject_id;
  if target.message_id is null
     or (auth.uid() is not null
         and not (messaging.is_participant(viewer, target.conversation_id)
                  and messaging.visible_to(viewer, target))) then
    return null;
  end if;
  return jsonb_build_object(
    'message_id', target.message_id, 'conversation_id', target.conversation_id,
    'messages', (
      select jsonb_agg(jsonb_build_object(
        'message_id', x.message_id, 'sender_actor_id', x.sender_actor_id, 'text', x.text,
        'state', x.state, 'created_at', x.created_at) order by x.created_at, x.message_id)
      from (
        select m.* from messaging.messages m
        where m.conversation_id = target.conversation_id
          and (m.created_at, m.message_id) <= (target.created_at, target.message_id)
          and (auth.uid() is null or messaging.visible_to(viewer, m))
        order by m.created_at desc, m.message_id desc
        limit 6) x));
end
$$;

create function messaging.message_owner(subject_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select a.account_id from messaging.messages m
  join actors.actors a on a.actor_id = m.sender_actor_id
  where m.message_id = message_owner.subject_id
$$;

insert into moderation.subject_types (type, snapshot_fn, set_hidden_fn, scope_fn, owner_fn)
values ('message',
        'messaging.message_snapshot(uuid)',
        -- Generic: hiding is read from moderation.hidden_subjects (visible_to),
        -- and a message is in global scope, as for a profile.
        'actors.profile_set_hidden(uuid,boolean)',
        'actors.profile_scope(uuid)',
        'messaging.message_owner(uuid)');

revoke execute on all functions in schema messaging from public, anon, authenticated;
grant execute on all functions in schema messaging to service_role;

-- api ---------------------------------------------------------------------------------

insert into kernel.write_rpcs (object) values
  ('api.open_direct(uuid)'),
  ('messaging.open_direct(uuid,uuid)'),
  ('api.send(uuid,text)'),
  ('messaging.send(uuid,uuid,text)')
on conflict do nothing;

create function api.open_direct(actor uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return messaging.open_direct(auth.uid(), open_direct.actor);
end
$$;

create function api.send(conversation uuid, text text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return messaging.send(auth.uid(), send.conversation, send.text);
end
$$;

create function api.mark_read(conversation uuid, up_to uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform messaging.mark_read(auth.uid(), mark_read.conversation, mark_read.up_to);
end
$$;

create function api.set_message_policy(policy text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform messaging.set_message_policy(auth.uid(), set_message_policy.policy);
end
$$;

create function api.get_message_policy()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return messaging.get_message_policy(auth.uid());
end
$$;

create function api.can_message(actor uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return messaging.can_message(auth.uid(), can_message.actor);
end
$$;

create function api.list_conversations(
  cursor_at timestamptz default null, cursor_id uuid default null
)
returns table (
  conversation_id uuid, kind text, other_actor_id uuid, other_name text,
  other_avatar_media_id uuid, last_message_id uuid, last_sender_actor_id uuid,
  last_text text, last_at timestamptz, unread_count integer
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

create function api.list_messages(
  conversation uuid, cursor_at timestamptz default null, cursor_id uuid default null
)
returns table (
  message_id uuid, sender_actor_id uuid, text text, state text, created_at timestamptz,
  mine boolean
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
  return query select * from messaging.list_messages(
    auth.uid(), list_messages.conversation, list_messages.cursor_at, list_messages.cursor_id);
end
$$;

revoke execute on function
  api.open_direct(uuid), api.send(uuid, text), api.mark_read(uuid, uuid),
  api.set_message_policy(text), api.get_message_policy(), api.can_message(uuid),
  api.list_conversations(timestamptz, uuid), api.list_messages(uuid, timestamptz, uuid)
from public, anon, authenticated;
grant execute on function
  api.open_direct(uuid), api.send(uuid, text), api.mark_read(uuid, uuid),
  api.set_message_policy(text), api.get_message_policy(), api.can_message(uuid),
  api.list_conversations(timestamptz, uuid), api.list_messages(uuid, timestamptz, uuid)
to authenticated, service_role;

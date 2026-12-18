-- 0037 messaging realtime (K66, database part): live message delivery.
--
-- Channels (Supabase Realtime broadcast, private channels only):
--   conversation:<conversation_id>  a new message in that conversation; for an
--                                   open conversation screen.
--   inbox:<account_id>              a new message for this member in any
--                                   conversation; for the conversation list and
--                                   unread counts. The account id is the
--                                   session's user id, so the client needs no
--                                   lookup before it subscribes.
-- Ids are lower-case uuid text. Event `message.sent`; payload message_id,
-- conversation_id, sender_actor_id and created_at (realtime.send adds its own
-- `id`). Never the text: the client fills it from api.list_messages, which
-- applies the read rules at that moment.
--
-- A message is broadcast when it becomes visible to someone other than its
-- sender: on insert as `sent`, or when a held message is let through. The
-- inbox event goes to each other current participant who can see it
-- (messaging.visible_to); the conversation event goes out when at least one
-- can. The sender's own inbox gets nothing.
--
-- Joining: Realtime checks SELECT on realtime.messages when a client joins a
-- private channel. kv_messaging_join lets in, for broadcast only, a current
-- participant (not left) of the conversation and the member to their own
-- inbox, and only accounts that may take part (messaging.may_join). No INSERT
-- policy: clients cannot broadcast on these channels themselves. Presence is
-- refused.
--
-- Leaving and blocks: the policy is evaluated at join. A client that joined
-- before it left (or was removed) keeps its channel until it rejoins or
-- Realtime checks again (on reconnect or a new access token). Until then it
-- can receive ids and times only, never text: api.list_messages refuses
-- kv:not_found to a non-participant. The client unsubscribes on kv:not_found
-- and, after any gap, reconciles through list_messages and list_conversations.
-- A block keeps both members as participants and refuses new sends, so no new
-- event follows it.
--
-- Realtime's own migrations create realtime.messages and realtime.send on
-- hosted projects and the local stack. The bare database image that CI uses
-- has an empty realtime schema, so the policy is skipped there (with a
-- notice) and the trigger sends nothing; scripts/db/local-shim.sql stands
-- them in for runs without Docker.

-- The join check is called by the policy as `authenticated`. The schema's
-- tables keep no member grants.
grant usage on schema messaging to authenticated;

-- What to broadcast for message `m`: one row per channel. Empty for a message
-- no other current participant can see (held, hidden, or nobody left).
create function messaging.channel_events(m messaging.messages)
returns table (topic text, payload jsonb)
language sql
stable
set search_path = ''
as $$
  with event as (
    select jsonb_build_object(
      'message_id', (m).message_id, 'conversation_id', (m).conversation_id,
      'sender_actor_id', (m).sender_actor_id, 'created_at', (m).created_at) as payload
  ),
  recipients as (
    select a.account_id
    from messaging.participants p
    join actors.actors a on a.actor_id = p.actor_id and a.account_id is not null
    where p.conversation_id = (m).conversation_id and p.actor_id <> (m).sender_actor_id
      and p.left_at is null and messaging.visible_to(p.actor_id, m)
  )
  select 'conversation:' || (m).conversation_id::text, e.payload
  from event e where exists (select from recipients)
  union all
  select 'inbox:' || r.account_id::text, e.payload
  from recipients r cross join event e
$$;

create function messaging.broadcast_message()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  ev record;
begin
  if tg_op = 'UPDATE' and old.state = new.state then
    return null;
  end if;
  -- See the header: absent only in the bare database image.
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    return null;
  end if;
  for ev in select * from messaging.channel_events(new) loop
    perform realtime.send(ev.payload, 'message.sent', ev.topic, true);
  end loop;
  return null;
end
$$;

create trigger messages_broadcast
  after insert or update of state on messaging.messages
  for each row execute function messaging.broadcast_message();

-- Whether the caller may join private channel `topic`: their own inbox, or a
-- conversation they currently take part in. False for anything else, never an
-- error, so a malformed topic is simply refused.
create function messaging.may_join(topic text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  account uuid := auth.uid();
begin
  if account is null or may_join.topic is null
     or not coalesce(identity.can_participate(account), false) then
    return false;
  elsif may_join.topic = 'inbox:' || account::text then
    return true;
  elsif may_join.topic ~ '^conversation:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return coalesce(messaging.is_participant(
      actors.actor_of(account), substr(may_join.topic, 14)::uuid), false);
  end if;
  return false;
end
$$;

revoke execute on function messaging.channel_events(messaging.messages),
  messaging.broadcast_message(), messaging.may_join(text)
from public, anon, authenticated;
grant execute on function messaging.channel_events(messaging.messages),
  messaging.broadcast_message(), messaging.may_join(text)
to service_role;
grant execute on function messaging.may_join(text) to authenticated;

do $$
begin
  if to_regclass('realtime.messages') is null then
    raise notice 'realtime.messages is missing: kv_messaging_join not created (bare database image)';
    return;
  end if;
  execute $p$
    create policy kv_messaging_join on realtime.messages
      for select to authenticated
      using (
        messages.extension = 'broadcast'
        and messages.topic = (select realtime.topic())
        and (select messaging.may_join((select realtime.topic())))
      )
  $p$;
end
$$;

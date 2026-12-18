-- 0037 messaging realtime (K66, database part): live message delivery.
--
-- Channel (Supabase Realtime broadcast, private channels only):
--   inbox:<account_id>  a new message for this member in any conversation. The
--                       conversation list, unread counts and an open
--                       conversation screen (which filters by conversation_id)
--                       all listen here. The account id is the session's user
--                       id, so the client needs no lookup before it subscribes.
-- There is no per-conversation channel: one would keep delivering to a member
-- who was removed or blocked until Realtime checked the join again, while an
-- inbox event is decided per recipient when the message is sent.
-- Ids are lower-case uuid text. Event `message.sent`; payload message_id,
-- conversation_id, sender_actor_id and created_at (realtime.send adds its own
-- `id`). Never the text: the client fills it from api.list_messages, which
-- applies the read rules at that moment.
--
-- A message is broadcast when it becomes visible to someone other than its
-- sender: on insert as `sent`, or when a held message is let through. The
-- event goes to the inbox of each other current participant (not left) who
-- can see it (messaging.visible_to), may take part (identity.can_participate)
-- and has no block either way with the sender. The sender's own inbox gets
-- nothing.
--
-- Joining: Realtime checks SELECT on realtime.messages when a client joins a
-- private channel. kv_messaging_join lets a member into their own inbox, for
-- broadcast only, and only accounts that may take part (messaging.may_join).
-- No INSERT policy: clients cannot broadcast on these channels themselves.
-- Presence is refused. A client that joined its inbox before it was suspended
-- keeps the channel until Realtime checks again, but gets no new events.
--
-- Realtime's own migrations create realtime.messages and realtime.send on
-- hosted projects and the local stack. The bare database image that CI uses
-- has an empty realtime schema, so the policy is skipped there (with a
-- notice) and the trigger sends nothing; scripts/db/local-shim.sql stands
-- them in for runs without Docker. If realtime.messages appears later,
-- `select messaging.ensure_realtime_policy()` adds the policy, and
-- scripts/db/verify.sql reports it while it is missing.

-- The join check is called by the policy as `authenticated`. The schema's
-- tables keep no member grants.
grant usage on schema messaging to authenticated;

-- What to broadcast for message `m`: one row per recipient inbox. Empty for a
-- message no other current participant can see (held, hidden, or nobody left).
create function messaging.channel_events(m messaging.messages)
returns table (topic text, payload jsonb)
language sql
stable
set search_path = ''
as $$
  select 'inbox:' || a.account_id::text,
         jsonb_build_object(
           'message_id', (m).message_id, 'conversation_id', (m).conversation_id,
           'sender_actor_id', (m).sender_actor_id, 'created_at', (m).created_at)
  from messaging.participants p
  join actors.actors a on a.actor_id = p.actor_id and a.account_id is not null
  where p.conversation_id = (m).conversation_id and p.actor_id <> (m).sender_actor_id
    and p.left_at is null and messaging.visible_to(p.actor_id, m)
    and identity.can_participate(a.account_id)
    and not coalesce(graph.blocked_between(p.actor_id, (m).sender_actor_id), false)
$$;

create function messaging.broadcast_message()
returns trigger
language plpgsql
security definer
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

-- Whether the caller may join private channel `topic`: only their own inbox,
-- and only while they may take part. False for anything else, never an error,
-- so a malformed topic is simply refused.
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
  end if;
  return may_join.topic = 'inbox:' || account::text;
end
$$;

-- Creates (or re-creates) the join policy on realtime.messages. A no-op, with
-- a notice, where realtime.messages does not exist (the bare database image).
-- Run by this migration; run it again by hand if Realtime's tables were added
-- after it (scripts/db/verify.sql reports the missing policy).
create function messaging.ensure_realtime_policy()
returns void
language plpgsql
set search_path = ''
as $$
begin
  if to_regclass('realtime.messages') is null then
    raise notice 'realtime.messages is missing: kv_messaging_join not created (bare database image)';
    return;
  end if;
  execute 'drop policy if exists kv_messaging_join on realtime.messages';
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

revoke execute on function messaging.channel_events(messaging.messages),
  messaging.broadcast_message(), messaging.may_join(text), messaging.ensure_realtime_policy()
from public, anon, authenticated;
grant execute on function messaging.channel_events(messaging.messages),
  messaging.broadcast_message(), messaging.may_join(text)
to service_role;
grant execute on function messaging.may_join(text) to authenticated;

select messaging.ensure_realtime_policy();

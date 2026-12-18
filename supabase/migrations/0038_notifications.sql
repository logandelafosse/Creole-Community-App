-- 0038 notifications (K70): the inbox and the delivery rules.
--
-- Other modules never call notifications; they emit domain_events, and the
-- dispatch-events route calls notifications.deliver(event_id) for each one
-- (server only, through api.deliver_notifications). deliver maps the event
-- type to a notification type and reads the event's recipients hint
-- (`recipients` [{account, role}] or `recipient_actor_ids`). It drops a
-- recipient who is the actor, is hidden from the actor (graph.hidden_between:
-- a block either way or a mute), has the type off, or can no longer see the
-- subject: a reply needs the comment to be visible to them
-- (content.target_open_to, so a member who left a private group is not
-- told), a join request needs them to still organize the group.
--
-- A notification is a type plus ids (params), never sentences or member
-- text: a message notification names the conversation and message only.
-- Delivery is at least once, so each event is delivered once
-- (notifications.delivered_events), and the same recipient, type, subject and
-- actor within notifications.dedupe_seconds is folded into the unseen row,
-- which moves up to the newest event's time and ids.
--
-- Types not wired yet (event change and reminder, claims, sanction notice)
-- are added with the issues that emit their events. Push (send-push,
-- receipts) is K71; the off check already lives here.

insert into kernel.config (key, value) values
  -- Placeholder until Logan decides: one row per recipient, type, subject and
  -- actor in ten minutes.
  ('notifications.dedupe_seconds', '600')
on conflict (key) do nothing;

create schema if not exists notifications;
revoke all on schema notifications from public, anon, authenticated;
grant usage on schema notifications to service_role;

alter default privileges in schema notifications revoke execute on functions from public;
alter default privileges in schema notifications revoke execute on functions from anon, authenticated;

-- Tables ---------------------------------------------------------------------------

create table notifications.notification_types (
  type text primary key check (type ~ '^[a-z][a-z_]*$'),
  default_on boolean not null
);

insert into notifications.notification_types (type, default_on) values
  ('new_message', true), ('reply', true), ('new_follower', true), ('join_request', true);

create table notifications.notifications (
  notification_id uuid primary key default gen_random_uuid(),
  recipient_account_id uuid not null references identity.accounts (account_id) on delete cascade,
  type text not null references notifications.notification_types (type) on delete cascade,
  -- Ids and codes only: every string is one token with no spaces (`+` for
  -- a timestamp's offset). A backstop: the guarantee is that deliver builds
  -- params from ids alone, never from member text.
  params jsonb not null default '{}'::jsonb check (
    jsonb_typeof(params) = 'object'
    and not jsonb_path_exists(params,
      '$.** ? (@.type() == "string" && !(@ like_regex "^[A-Za-z0-9_.:+-]{1,64}$"))')),
  actor_id uuid references actors.actors (actor_id) on delete cascade,
  subject_type text check (subject_type ~ '^[a-z][a-z_]*$'),
  subject_id uuid,
  seen_at timestamptz,
  -- clock_timestamp keeps rows in the order they were made.
  created_at timestamptz not null default clock_timestamp()
);
create index notifications_inbox
  on notifications.notifications (recipient_account_id, created_at desc, notification_id desc);

create table notifications.preferences (
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  type text not null references notifications.notification_types (type) on delete cascade,
  "on" boolean not null,
  updated_at timestamptz not null default now(),
  primary key (account_id, type)
);

-- One row per device: a token signed in by another account moves to it.
create table notifications.push_tokens (
  token text primary key check (length(token) between 1 and 512),
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  platform text not null check (platform in ('ios', 'android')),
  last_seen_at timestamptz not null default now()
);
create index push_tokens_account on notifications.push_tokens (account_id);

-- Events already delivered, so a repeat delivery creates nothing.
create table notifications.delivered_events (
  event_id bigint primary key,
  delivered_at timestamptz not null default now()
);

alter table notifications.notification_types enable row level security;
alter table notifications.notifications enable row level security;
alter table notifications.preferences enable row level security;
alter table notifications.push_tokens enable row level security;
alter table notifications.delivered_events enable row level security;

revoke all on all tables in schema notifications from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema notifications to service_role;

-- Rules ------------------------------------------------------------------------------

-- The account's choice for a type, or the type's default.
create function notifications.is_on(account uuid, type text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select p."on" from notifications.preferences p
     where p.account_id = is_on.account and p.type = is_on.type),
    (select t.default_on from notifications.notification_types t where t.type = is_on.type),
    false)
$$;

-- Turn one event into inbox rows; returns how many. Server only. Runs as
-- the owner with no caller, so graph, content and groups answer for any
-- recipient.
create function notifications.deliver(event_id bigint)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  ev kernel.domain_events;
  p jsonb;
  kind text;
  actor uuid;
  s_type text;
  s_id uuid;
  args jsonb;
  made integer;
begin
  select e.* into ev from kernel.domain_events e where e.id = deliver.event_id;
  if ev.id is null then
    return 0;
  end if;
  p := ev.payload;

  case ev.event_type
    when 'message.sent' then
      kind := 'new_message'; actor := p->>'sender_actor_id';
      s_type := 'conversation'; s_id := p->>'conversation_id';
      args := jsonb_build_object('conversation_id', s_id, 'message_id', p->'message_id');
    when 'comment.created' then
      kind := 'reply'; actor := p->>'author_actor_id';
      s_type := 'post'; s_id := p->>'post_id';
      args := jsonb_build_object('post_id', s_id, 'comment_id', p->'comment_id');
    -- A followed page has no account and its managers are not told (v1), so
    -- following a page notifies nobody.
    when 'follow.created' then
      kind := 'new_follower'; actor := p->>'follower_actor_id';
      s_type := 'actor'; s_id := p->>'followee_actor_id';
      args := '{}'::jsonb;
    when 'group.join_requested' then
      kind := 'join_request'; actor := p->>'actor_id';
      s_type := 'group'; s_id := p->>'group_id';
      args := jsonb_build_object('group_id', s_id, 'request_id', p->'request_id');
    else
      return 0;
  end case;
  insert into notifications.delivered_events (event_id) values (ev.id) on conflict do nothing;
  if not found then
    return 0;
  end if;

  with r as (
    select r.account
    from (
      select (x->>'account')::uuid as account
      from jsonb_array_elements(coalesce(p->'recipients', '[]'::jsonb)) x
      union
      -- A page actor has no account (null), so it is dropped below.
      select a.account_id
      from jsonb_array_elements_text(coalesce(p->'recipient_actor_ids', '[]'::jsonb)) x
      join actors.actors a on a.actor_id = x::uuid
    ) r
    where r.account is not null
      and actors.actor_of(r.account) is not null
      and actors.actor_of(r.account) is distinct from actor
      and not actors.can_act_as(r.account, actor)
      and not coalesce(graph.hidden_between(actors.actor_of(r.account), actor), true)
      and notifications.is_on(r.account, kind)
      and case ev.event_type
        when 'comment.created' then
          content.target_open_to(r.account, 'comment', (p->>'comment_id')::uuid)
        when 'group.join_requested' then groups.is_organizer(r.account, s_id)
        else true
      end
  ),
  -- An unseen row from the same actor about the same subject in the window
  -- takes the new event's time and ids; a seen one is left for a new row.
  folded as (
    update notifications.notifications n
    set created_at = clock_timestamp(), params = args
    from r
    where n.recipient_account_id = r.account and n.type = kind and n.seen_at is null
      and n.subject_type is not distinct from s_type and n.subject_id is not distinct from s_id
      and n.actor_id is not distinct from actor
      and n.created_at > now() - make_interval(
        secs => kernel.config_int('notifications.dedupe_seconds', 600))
    returning n.recipient_account_id
  )
  insert into notifications.notifications
    (recipient_account_id, type, params, actor_id, subject_type, subject_id)
  select r.account, kind, args, actor, s_type, s_id
  from r
  where r.account not in (select f.recipient_account_id from folded f);
  get diagnostics made = row_count;
  return made;
end
$$;

-- Reads and personal state -------------------------------------------------------------

-- The caller's notifications, newest first, 20 to a page, leaving out any from
-- an actor now hidden from them. Page with the last row's created_at and
-- notification_id.
create function notifications.list_notifications(
  account uuid, cursor_at timestamptz, cursor_id uuid
)
returns table (
  notification_id uuid, type text, params jsonb, actor_id uuid, subject_type text,
  subject_id uuid, seen_at timestamptz, created_at timestamptz
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  me uuid := actors.actor_of(list_notifications.account);
begin
  perform identity.require_participant(list_notifications.account);
  if (list_notifications.cursor_at is null) <> (list_notifications.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;
  return query
  select n.notification_id, n.type, n.params, n.actor_id, n.subject_type, n.subject_id,
    n.seen_at, n.created_at
  from notifications.notifications n
  where n.recipient_account_id = list_notifications.account
    and (n.actor_id is null or not coalesce(graph.hidden_between(me, n.actor_id), false))
    and (list_notifications.cursor_at is null
         or (n.created_at, n.notification_id)
            < (list_notifications.cursor_at, list_notifications.cursor_id))
  order by n.created_at desc, n.notification_id desc
  limit 20;
end
$$;

-- Mark the caller's notification `up_to` and every older one seen.
create function notifications.mark_seen(account uuid, up_to uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  target notifications.notifications;
begin
  perform identity.require_participant(mark_seen.account);
  select n.* into target from notifications.notifications n
  where n.notification_id = mark_seen.up_to and n.recipient_account_id = mark_seen.account;
  if target.notification_id is null then
    raise exception 'kv:not_found';
  end if;
  update notifications.notifications n set seen_at = now()
  where n.recipient_account_id = mark_seen.account and n.seen_at is null
    and (n.created_at, n.notification_id) <= (target.created_at, target.notification_id);
end
$$;

create function notifications.get_preferences(account uuid)
returns table (type text, "on" boolean)
language plpgsql
stable
set search_path = ''
as $$
begin
  perform identity.require_participant(get_preferences.account);
  return query
  select t.type, notifications.is_on(get_preferences.account, t.type)
  from notifications.notification_types t
  order by t.type;
end
$$;

create function notifications.set_preference(account uuid, type text, "on" boolean)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform identity.require_participant(set_preference.account);
  if set_preference."on" is null or not exists (
    select from notifications.notification_types t where t.type = set_preference.type) then
    raise exception 'kv:invalid';
  end if;
  insert into notifications.preferences as p (account_id, type, "on")
  values (set_preference.account, set_preference.type, set_preference."on")
  on conflict on constraint preferences_pkey do update set "on" = excluded."on", updated_at = now();
end
$$;

create function notifications.register_push_token(account uuid, token text, platform text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  clean text := nullif(btrim(register_push_token.token), '');
begin
  perform identity.require_participant(register_push_token.account);
  if clean is null or length(clean) > 512
     or register_push_token.platform is null
     or register_push_token.platform not in ('ios', 'android') then
    raise exception 'kv:invalid';
  end if;
  insert into notifications.push_tokens as t (token, account_id, platform)
  values (clean, register_push_token.account, register_push_token.platform)
  on conflict on constraint push_tokens_pkey do update
    set account_id = excluded.account_id, platform = excluded.platform, last_seen_at = now();
end
$$;

-- Any signed-in account may remove its own token, so sign-out always works.
create function notifications.remove_push_token(account uuid, token text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if nullif(btrim(remove_push_token.token), '') is null then
    raise exception 'kv:invalid';
  end if;
  delete from notifications.push_tokens t
  where t.token = btrim(remove_push_token.token) and t.account_id = remove_push_token.account;
end
$$;

revoke execute on all functions in schema notifications from public, anon, authenticated;
grant execute on all functions in schema notifications to service_role;

-- api ---------------------------------------------------------------------------------
-- set_preference, mark_seen and the token RPCs change only the caller's own
-- settings: no admit (spec 4.15) and no event. The exemptions for
-- set_preference and the token RPCs are in supabase/invariant_exemptions.sql.

insert into kernel.write_rpcs (object) values
  ('api.register_push_token(text,text)'),
  ('notifications.register_push_token(uuid,text,text)'),
  ('api.remove_push_token(text)'),
  ('notifications.remove_push_token(uuid,text)')
on conflict do nothing;

create function api.list_notifications(cursor_at timestamptz default null, cursor_id uuid default null)
returns table (
  notification_id uuid, type text, params jsonb, actor_id uuid, subject_type text,
  subject_id uuid, seen_at timestamptz, created_at timestamptz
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
  return query select * from notifications.list_notifications(
    auth.uid(), list_notifications.cursor_at, list_notifications.cursor_id);
end
$$;

create function api.mark_seen(up_to uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform notifications.mark_seen(auth.uid(), mark_seen.up_to);
end
$$;

create function api.get_preferences()
returns table (type text, "on" boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from notifications.get_preferences(auth.uid());
end
$$;

create function api.set_preference(type text, "on" boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform notifications.set_preference(auth.uid(), set_preference.type, set_preference."on");
end
$$;

create function api.register_push_token(token text, platform text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform notifications.register_push_token(
    auth.uid(), register_push_token.token, register_push_token.platform);
end
$$;

create function api.remove_push_token(token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform notifications.remove_push_token(auth.uid(), remove_push_token.token);
end
$$;

-- For the dispatch-events route (server only).
create function api.deliver_notifications(event_id bigint)
returns integer
language sql
set search_path = ''
as $$ select notifications.deliver(deliver_notifications.event_id) $$;

revoke execute on function
  api.list_notifications(timestamptz, uuid), api.mark_seen(uuid), api.get_preferences(),
  api.set_preference(text, boolean), api.register_push_token(text, text),
  api.remove_push_token(text), api.deliver_notifications(bigint)
from public, anon, authenticated;
grant execute on function
  api.list_notifications(timestamptz, uuid), api.mark_seen(uuid), api.get_preferences(),
  api.set_preference(text, boolean), api.register_push_token(text, text),
  api.remove_push_token(text)
to authenticated, service_role;
grant execute on function api.deliver_notifications(bigint) to service_role;

-- 0051 event changes (K85): change, cancel, and remind (spec 4.12, 4.15).
--
-- * Who may change or cancel an event (events.can_manage): anyone who may act
--   as its organizer (the member, or a manager of the organizing page), for an
--   event made in the app. An import belongs to its source, which keeps it in
--   step (events.upsert_external), so the app changes none. event_rows' `mine`
--   now says the same thing, so the client shows Edit and Cancel to exactly
--   the people the server lets through.
-- * api.update_event(event, patch): admit first on the new text, then the
--   patch (title, description, starts_at, ends_at, time_zone, mode, place,
--   online_url; null clears) over the saved event, with create_event's rules.
--   A cancelled or finished event, or one moved into the past, is refused. A
--   patch that changes nothing writes and emits nothing. Otherwise one
--   event.changed per call, however many fields changed. New text sends the
--   announcing post back to screening (post.edited), and a held term holds
--   it, as an edit to a post would (content.revise_subject_post).
-- * api.cancel_event(event): admit first; the event's state becomes
--   'cancelled', its post's preview says so, and event.cancelled goes out
--   once. It leaves list_events (which lists 'scheduled' only) and opens as
--   cancelled in get_event. RSVPs stay, so the notice still finds who was going.
-- * Reminders: events.scan_reminders(), each minute from pg_cron (SQL only,
--   like 0015's prune), finds scheduled events with someone going that start
--   within events.reminder_lead_minutes (a placeholder until the K40 [N]
--   decision) and records each in events.reminders before emitting
--   event.reminder_due. The row's primary key makes the reminder once per
--   event, however often the scan runs. Moving an event's start forgets its
--   reminder, so the new time gets one.
-- * Notifications: event_changed, event_cancelled and event_reminder. deliver
--   reads who is going from the RSVPs when it runs (an import's change names
--   no recipients), with the organizer as the actor, so blocks, mutes, the
--   organizer themselves and switched-off types drop out as for other types,
--   and anyone who can no longer see the announcing post is not told.
-- * Domain events carry ids only: event_id, post_id, organizer_actor_id.

insert into kernel.config (key, value) values
  -- Placeholder until Logan decides the reminder lead time (K40 [N]).
  ('events.reminder_lead_minutes', '60')
on conflict (key) do nothing;

-- Tables --------------------------------------------------------------------------------

-- One row per event reminded: when it was due and when the scan sent it.
create table events.reminders (
  event_id uuid primary key references events.events (event_id) on delete cascade,
  due_at timestamptz not null,
  sent_at timestamptz not null default now()
);
-- Server only, like the other events tables.
alter table events.reminders enable row level security;
revoke all on events.reminders from public, anon, authenticated;
grant select, insert, update, delete on events.reminders to service_role;

-- Content: a subject post's revision --------------------------------------------------------

-- A member's subject post after its subject changed: the new preview, and when
-- the subject's text changed (`rescreen`), back to screening through
-- post.edited, held with `hold_reason` when admit held the new text. As in
-- edit_post, a word hold stays a word hold. Returns the post's state (null
-- when there is no live post). Server only: the caller ran admit.
create function content.revise_subject_post(
  post uuid, preview jsonb, rescreen boolean, hold_reason text
)
returns text
language plpgsql
set search_path = ''
as $$
declare
  prior content.posts;
  new_state text;
begin
  select p.* into prior from content.posts p
  where p.post_id = revise_subject_post.post and p.state <> 'deleted'
  for update;
  if not found then
    return null;
  end if;
  new_state := case when revise_subject_post.rescreen and revise_subject_post.hold_reason is not null
                    then 'held' else prior.state end;

  update content.posts p
  set subject_preview = revise_subject_post.preview,
      state = new_state,
      screening_state = case when revise_subject_post.rescreen then 'pending'
                             else p.screening_state end,
      hold_reason = case
        when new_state <> 'held' then null
        when prior.hold_reason = 'held_term' then 'held_term'
        when revise_subject_post.rescreen and revise_subject_post.hold_reason is not null
          then revise_subject_post.hold_reason
        else prior.hold_reason
      end
  where p.post_id = prior.post_id;

  if revise_subject_post.rescreen then
    perform kernel.emit('post.edited', jsonb_build_object(
      'post_id', prior.post_id, 'author_actor_id', prior.author_actor_id,
      'group_id', prior.group_id, 'state', new_state));
  end if;
  return new_state;
end
$$;

revoke execute on function content.revise_subject_post(uuid, jsonb, boolean, text)
from public, anon, authenticated;
grant execute on function content.revise_subject_post(uuid, jsonb, boolean, text)
to service_role;

-- Helpers -------------------------------------------------------------------------------

-- Whether `account` may change or cancel event `e`.
create function events.can_manage(account uuid, e events.events)
returns boolean
language sql
stable
set search_path = ''
as $$
  select (can_manage.e).source_key is null
    and coalesce(actors.can_act_as(can_manage.account, (can_manage.e).organizer_actor_id), false)
$$;

-- As in 0046, plus `state` for a cancelled event.
create or replace function events.preview(e events.events)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'title', (e).title, 'starts_at', (e).starts_at, 'ends_at', (e).ends_at,
    'time_zone', (e).time_zone, 'mode', (e).mode, 'place', (e).place,
    'state', case when (e).state = 'cancelled' then 'cancelled' end))
$$;

-- As in 0046, but `mine` is events.can_manage: whether the reader may change it.
create or replace function events.event_rows(account uuid, ids uuid[])
returns table (
  event_id uuid, post_id uuid, organizer_actor_id uuid, organizer_kind text,
  organizer_name text, organizer_avatar_media_id uuid, organizer_hidden boolean, title text,
  description text, starts_at timestamptz, ends_at timestamptz, time_zone text, event_mode text,
  place text, online_url text, group_id uuid, state text, going_count integer, going boolean,
  mine boolean
)
language sql
stable
set search_path = ''
as $$
  select e.event_id, e.post_id, e.organizer_actor_id, c.kind, c.name, c.avatar_media_id,
    c.hidden, e.title, e.description, e.starts_at, e.ends_at, e.time_zone, e.mode, e.place,
    e.online_url, e.group_id, e.state,
    (select count(*)::integer from events.rsvps r
     join actors.actors a on a.actor_id = r.actor_id and a.status = 'active'
     where r.event_id = e.event_id),
    exists (select from events.rsvps r
            where r.event_id = e.event_id and r.actor_id = actors.actor_of(event_rows.account)),
    events.can_manage(event_rows.account, e)
  from unnest(event_rows.ids) with ordinality u (id, ord)
  join events.events e on e.event_id = u.id
  left join lateral content.author_card(e.organizer_actor_id, event_rows.account) c on true
  order by u.ord
$$;

-- The accounts going to an event: who its notices go to.
create function events.going_accounts(event uuid)
returns setof uuid
language sql
stable
set search_path = ''
as $$
  select a.account_id
  from events.rsvps r
  join actors.actors a on a.actor_id = r.actor_id
  where r.event_id = going_accounts.event and a.account_id is not null
$$;

-- The event `event` locked for a change by `account`: not found when they
-- can't see it, forbidden when they see it but may not manage it.
create function events.managed(account uuid, event uuid)
returns events.events
language plpgsql
set search_path = ''
as $$
declare
  e events.events;
begin
  select x.* into e from events.events x where x.event_id = managed.event for update;
  if not found then
    raise exception 'kv:not_found';
  end if;
  if not events.can_manage(managed.account, e) then
    if exists (select from content.posts p
               where p.post_id = e.post_id and content.visible_to(managed.account, p)) then
      raise exception 'kv:forbidden';
    end if;
    raise exception 'kv:not_found';
  end if;
  return e;
end
$$;

-- Writes --------------------------------------------------------------------------------

-- Change an event the caller manages. `patch` holds only the fields to change
-- (see the header); times without an offset are read in the event's zone,
-- the new one if the patch changes it.
create function events.update_event(account uuid, event uuid, patch jsonb)
returns table (event_id uuid, post_id uuid, state text, reason text)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  allowed constant text[] := array[
    'title', 'description', 'starts_at', 'ends_at', 'time_zone', 'mode', 'place', 'online_url'];
  gate moderation.admission;
  held boolean;
  prior events.events;
  e events.events;
  new_text boolean;
  post_state text;
begin
  gate := moderation.admit('event', concat_ws(E'\n', update_event.patch ->> 'title',
    update_event.patch ->> 'description', update_event.patch ->> 'place'));
  held := moderation.require(gate) = 'hold';

  if jsonb_typeof(update_event.patch) is distinct from 'object' or exists (
    select from jsonb_each(update_event.patch) f
    where f.key <> all (allowed) or jsonb_typeof(f.value) not in ('string', 'null')
  ) then
    raise exception 'kv:invalid';
  end if;
  prior := events.managed(update_event.account, update_event.event);
  if prior.group_id is not null and not groups.can_post(update_event.account, prior.group_id) then
    raise exception 'kv:forbidden';
  end if;
  if prior.state <> 'scheduled' or events.ends(prior.starts_at, prior.ends_at) < now() then
    raise exception 'kv:invalid';
  end if;

  e := events.fields(jsonb_build_object(
    'title', prior.title, 'description', prior.description, 'starts_at', prior.starts_at,
    'ends_at', prior.ends_at, 'time_zone', prior.time_zone, 'mode', prior.mode,
    'place', prior.place, 'online_url', prior.online_url) || update_event.patch);
  if (e.title, e.description, e.starts_at, e.ends_at, e.time_zone, e.mode, e.place, e.online_url)
     is not distinct from (prior.title, prior.description, prior.starts_at, prior.ends_at,
                           prior.time_zone, prior.mode, prior.place, prior.online_url) then
    return query select prior.event_id, prior.post_id,
      (select p.state from content.posts p where p.post_id = prior.post_id), null::text;
    return;
  end if;
  if events.ends(e.starts_at, e.ends_at) < now() then
    raise exception 'kv:invalid';
  end if;

  update events.events x
  set title = e.title, description = e.description, starts_at = e.starts_at,
      ends_at = e.ends_at, time_zone = e.time_zone, mode = e.mode, place = e.place,
      online_url = e.online_url, updated_at = now()
  where x.event_id = prior.event_id
  returning x.* into e;
  if e.starts_at <> prior.starts_at then
    delete from events.reminders r where r.event_id = e.event_id;
  end if;

  new_text := (e.title, e.description, e.place)
              is distinct from (prior.title, prior.description, prior.place);
  post_state := content.revise_subject_post(e.post_id, events.preview(e), new_text,
    case when held then gate.reason_code end);

  perform kernel.emit('event.changed', jsonb_build_object(
    'event_id', e.event_id, 'post_id', e.post_id, 'organizer_actor_id', e.organizer_actor_id));

  return query select e.event_id, e.post_id, post_state,
    case when held and new_text then gate.reason_code end;
exception
  when check_violation or not_null_violation or data_exception then
    raise exception 'kv:invalid';
end
$$;

-- Cancel an event the caller manages. Cancelling a cancelled event does
-- nothing; a finished one is refused. No groups.can_post check, on purpose:
-- an organizer removed from the event's group may still call it off.
create function events.cancel_event(account uuid, event uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  e events.events;
begin
  perform moderation.require(moderation.admit('event'));
  e := events.managed(cancel_event.account, cancel_event.event);
  if e.state = 'cancelled' then
    return;
  end if;
  if events.ends(e.starts_at, e.ends_at) < now() then
    raise exception 'kv:invalid';
  end if;

  update events.events x set state = 'cancelled', updated_at = now()
  where x.event_id = e.event_id
  returning x.* into e;
  perform content.revise_subject_post(e.post_id, events.preview(e), false, null);

  perform kernel.emit('event.cancelled', jsonb_build_object(
    'event_id', e.event_id, 'post_id', e.post_id, 'organizer_actor_id', e.organizer_actor_id));
end
$$;

-- Remind people going to each event that starts within the lead time, once
-- per event. Returns how many events were reminded. A run that reminds
-- nobody leaves no job_runs row (it runs each minute).
create function events.scan_reminders()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  lead interval := make_interval(
    mins => greatest(0, kernel.config_int('events.reminder_lead_minutes', 60)));
  r record;
  sent integer := 0;
begin
  for r in
    with due as (
      insert into events.reminders (event_id, due_at)
      select e.event_id, e.starts_at - lead
      from events.events e
      where e.state = 'scheduled' and e.starts_at > now() and e.starts_at <= now() + lead
        and exists (select from events.rsvps v where v.event_id = e.event_id)
      on conflict (event_id) do nothing
      returning event_id
    )
    select e.event_id, e.post_id, e.organizer_actor_id
    from due join events.events e on e.event_id = due.event_id
    order by e.starts_at, e.event_id
  loop
    perform kernel.emit('event.reminder_due', jsonb_build_object(
      'event_id', r.event_id, 'post_id', r.post_id, 'organizer_actor_id', r.organizer_actor_id));
    sent := sent + 1;
  end loop;
  if sent > 0 then
    perform kernel.finish_job(kernel.start_job('events_scan_reminders'), 'ok',
      jsonb_build_object('sent', sent));
  end if;
  return sent;
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-events-reminders', '* * * * *', 'select events.scan_reminders()');
  end if;
end
$$;

revoke execute on all functions in schema events from public, anon, authenticated;
grant execute on all functions in schema events to service_role;

-- Notifications ---------------------------------------------------------------------

insert into notifications.notification_types (type, default_on) values
  ('event_changed', true), ('event_cancelled', true), ('event_reminder', true);

-- As in 0049, with event.changed, event.cancelled and event.reminder_due.
create or replace function notifications.deliver(event_id bigint)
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
  -- Claims name the page as actor and reach every recipient.
  is_claim boolean;
  -- Event notices go to whoever is going, about the event's post.
  is_event boolean;
  post uuid;
  made integer;
begin
  select e.* into ev from kernel.domain_events e where e.id = deliver.event_id;
  if ev.id is null then
    return 0;
  end if;
  p := ev.payload;
  is_claim := ev.event_type in ('claim.submitted', 'claim.decided');
  is_event := ev.event_type in ('event.changed', 'event.cancelled', 'event.reminder_due');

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
    when 'claim.submitted' then
      kind := 'claim_submitted'; actor := p->>'page_id';
      s_type := 'claim'; s_id := p->>'claim_id';
      args := jsonb_build_object('claim_id', s_id, 'page_id', actor);
    when 'claim.decided' then
      kind := 'claim_decided'; actor := p->>'page_id';
      s_type := 'claim'; s_id := p->>'claim_id';
      args := jsonb_build_object('claim_id', s_id, 'page_id', actor,
        'result', case when (p->>'approved')::boolean then 'approved' else 'rejected' end);
    -- The organizer and post are read from the event: an import's change
    -- carries no organizer.
    when 'event.changed', 'event.cancelled', 'event.reminder_due' then
      kind := case ev.event_type when 'event.changed' then 'event_changed'
                                 when 'event.cancelled' then 'event_cancelled'
                                 else 'event_reminder' end;
      s_type := 'event'; s_id := p->>'event_id';
      -- A reminder is not sent for an event cancelled or started since the scan.
      select e.organizer_actor_id, e.post_id into actor, post
      from events.events e where e.event_id = s_id and (ev.event_type <> 'event.reminder_due'
        or (e.state = 'scheduled' and e.starts_at > now()));
      if actor is null then
        return 0;
      end if;
      args := jsonb_strip_nulls(jsonb_build_object('event_id', s_id, 'post_id', post));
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
      union
      select g.account from events.going_accounts(s_id) g (account) where is_event
    ) r
    where r.account is not null
      and actors.actor_of(r.account) is not null
      and (is_claim or (
        actors.actor_of(r.account) is distinct from actor
        and not actors.can_act_as(r.account, actor)
        and not coalesce(graph.hidden_between(actors.actor_of(r.account), actor), true)))
      and notifications.is_on(r.account, kind)
      and (not is_event or content.target_open_to(r.account, 'post', post))
      and case ev.event_type
        when 'comment.created' then
          content.target_open_to(r.account, 'comment', (p->>'comment_id')::uuid)
        when 'group.join_requested' then groups.is_organizer(r.account, s_id)
        when 'claim.submitted' then moderation.global_authority(r.account, null)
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

-- api -------------------------------------------------------------------------------------

insert into kernel.write_rpcs (object) values
  ('api.cancel_event(uuid)'),
  ('events.cancel_event(uuid,uuid)')
on conflict do nothing;

create function api.update_event(event uuid, patch jsonb)
returns table (event_id uuid, post_id uuid, state text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from events.update_event(auth.uid(), update_event.event,
                                                  update_event.patch);
end
$$;

create function api.cancel_event(event uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform events.cancel_event(auth.uid(), cancel_event.event);
end
$$;

revoke execute on function api.update_event(uuid, jsonb), api.cancel_event(uuid)
from public, anon, authenticated;
grant execute on function api.update_event(uuid, jsonb), api.cancel_event(uuid)
to authenticated, service_role;

-- 0046 events (K82): events, RSVPs, and one announcing post per event (spec 4.12).
--
-- * An event is shown through its announcing post: list_events and get_event
--   return an event only when its post is in content.posts_visible for the
--   caller. That one join applies the whole of content.visible_to (spec 3.4):
--   group visibility, blocks and mutes either way, the organizer's status,
--   a moderator hiding the post, and a held post seen only by its account.
--   Reports on an event are reports on its post (subject type 'post'), so no
--   subject type is registered here.
-- * A member's event: create_event calls moderation.admit('event', text)
--   first, checks actors.can_act_as and groups.can_post, and publishes the
--   post with content.publish_member_subject_post (new here; the page-only
--   publish_subject_post refuses members). A held term holds the post, and so
--   the event. The post has no text of its own: content.subject_texts maps
--   'event' to events.screening_text, so the post.published -> screen-content
--   flow screens the event's title, description and place, and a flag hides
--   the post and with it the event. A source's subject posts still screen as
--   '' (skipped), as before.
-- * An import: events.upsert_external (server only, for K86) keys on
--   (source_key, external_id). The event is organized by the source's page
--   and announced by publish_subject_post; a changed event is updated in
--   place and its post's preview refreshed. Events (L6) can't read sources
--   (L7), so the caller passes the page.
-- * Times are timestamptz (UTC) plus an IANA zone checked against
--   pg_timezone_names. Input times are ISO 8601 date-times; one with no
--   offset is read in that zone. An event with no end lasts
--   events.default_length_minutes (a placeholder) for listing and going.
-- * Domain events carry ids only: event.created, event.changed (an import
--   changed) and event.going (an RSVP made or taken back). No registry needs
--   them; notifications ignore types it has no case for.
-- * list_events' cursor is '<starts_at in epoch microseconds>_<event_id>',
--   opaque to the client. Feed's helpers (0028) are in the same layer.

create schema if not exists events;
revoke all on schema events from public, anon, authenticated;
grant usage on schema events to service_role;

insert into kernel.config (key, value) values
  -- Placeholder: how long an event with no end counts as running.
  ('events.default_length_minutes', '120')
on conflict (key) do nothing;

alter default privileges in schema events revoke execute on functions from public;
alter default privileges in schema events revoke execute on functions from anon, authenticated;

-- Tables --------------------------------------------------------------------------------

create table events.events (
  event_id uuid primary key default gen_random_uuid(),
  organizer_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  -- The account behind the event; null for an import.
  account_id uuid references identity.accounts (account_id) on delete cascade,
  title text not null check (length(title) between 1 and 200),
  description text check (length(description) <= 5000),
  starts_at timestamptz not null,
  ends_at timestamptz check (ends_at > starts_at),
  time_zone text not null check (length(time_zone) <= 64),
  mode text not null check (mode in ('online', 'in_person')),
  place text check (length(place) between 1 and 500),
  online_url text check (online_url ~ '^https://\S+$' and length(online_url) <= 2048),
  group_id uuid references groups.groups (group_id) on delete cascade,
  state text not null default 'scheduled' check (state in ('scheduled', 'cancelled')),
  source_key text check (source_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  external_id text check (length(external_id) between 1 and 500),
  post_id uuid references content.posts (post_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (mode <> 'online' or online_url is not null),
  check (mode <> 'in_person' or place is not null),
  check ((source_key is null) = (external_id is null)),
  check (account_id is not null or source_key is not null),
  unique (source_key, external_id)
);
create index events_upcoming on events.events (starts_at, event_id) where state = 'scheduled';
create index events_group on events.events (group_id, starts_at) where group_id is not null;

create table events.rsvps (
  event_id uuid not null references events.events (event_id) on delete cascade,
  actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (event_id, actor_id)
);
create index rsvps_actor on events.rsvps (actor_id);

-- Server only: members read and write through the api functions below.
alter table events.events enable row level security;
alter table events.rsvps enable row level security;
revoke all on all tables in schema events from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema events to service_role;

-- Content: subject posts by members, and screening their subject's text -------------------

-- The text to screen for a member's subject post, by subject type.
create table content.subject_texts (
  subject_type text primary key check (subject_type in ('article', 'event', 'resource')),
  text_fn regprocedure not null
);
alter table content.subject_texts enable row level security;
revoke all on content.subject_texts from public, anon, authenticated;
grant select, insert, update, delete on content.subject_texts to service_role;

-- A member's post featuring a subject (an event), as `acting_as`, optionally
-- in a group; held with `hold_reason` when admit held it. Server only: the
-- caller has run admit and checked can_act_as and can_post.
create function content.publish_member_subject_post(
  account uuid, acting_as uuid, subject_type text, subject_id uuid, preview jsonb,
  "group" uuid, lang text, hold_reason text
)
returns table (post_id uuid, state text)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  new_id uuid;
  new_state text := case when publish_member_subject_post.hold_reason is null
                         then 'published' else 'held' end;
begin
  insert into content.posts as p
    (author_actor_id, account_id, group_id, content_language, state, hold_reason,
     subject_type, subject_id, subject_preview)
  values (publish_member_subject_post.acting_as, publish_member_subject_post.account,
          publish_member_subject_post."group", publish_member_subject_post.lang, new_state,
          publish_member_subject_post.hold_reason, publish_member_subject_post.subject_type,
          publish_member_subject_post.subject_id, publish_member_subject_post.preview)
  returning p.post_id into new_id;

  perform kernel.emit('post.published', jsonb_build_object(
    'post_id', new_id, 'author_actor_id', publish_member_subject_post.acting_as,
    'group_id', publish_member_subject_post."group", 'state', new_state));
  return query select new_id, new_state;
end
$$;

-- As in 0024, plus: a member's subject post with no text of its own screens
-- its subject's text, read through content.subject_texts.
create or replace function content.post_screening_text(subject_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  p content.posts;
  fn regprocedure;
  body text;
begin
  select * into p from content.posts x
  where x.post_id = post_screening_text.subject_id and x.state <> 'deleted'
  for update;
  if not found then
    return null;
  end if;
  if p.text is null and p.account_id is not null then
    select s.text_fn into fn from content.subject_texts s where s.subject_type = p.subject_type;
    if fn is not null then
      execute format('select %s($1)', fn::regproc) into body using p.subject_id;
    end if;
  end if;
  return coalesce(p.text, body, '');
end
$$;

revoke execute on function
  content.publish_member_subject_post(uuid, uuid, text, uuid, jsonb, uuid, text, text)
from public, anon, authenticated;
grant execute on function
  content.publish_member_subject_post(uuid, uuid, text, uuid, jsonb, uuid, text, text)
to service_role;

-- Helpers -------------------------------------------------------------------------------

-- A time from input, an ISO 8601 date-time: with an offset (or Z) it is that
-- instant; without one it is a wall-clock time in `tz`. Null stays null;
-- anything else ('tomorrow', 'infinity', a zone abbreviation) is kv:invalid.
create function events.parse_time(value text, tz text)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
declare
  parts text[] := regexp_match(parse_time.value,
    '^(\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?)([Zz]|[+-]\d\d(?::?\d\d)?)?$');
  t timestamptz;
begin
  if parse_time.value is null then
    return null;
  elsif parts is null then
    raise exception 'kv:invalid';
  elsif parts[2] is null then
    t := parts[1]::timestamp at time zone parse_time.tz;
  else
    t := parse_time.value::timestamptz;
  end if;
  if not isfinite(t) then
    raise exception 'kv:invalid';
  end if;
  return t;
exception
  when others then
    raise exception 'kv:invalid';
end
$$;

-- When an event counts as over: its end, or its start plus the default length.
create function events.ends(starts_at timestamptz, ends_at timestamptz)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select coalesce(ends.ends_at, ends.starts_at
    + make_interval(mins => kernel.config_int('events.default_length_minutes', 120)))
$$;

-- The event fields of an input object, trimmed, with the times parsed in its
-- zone. The table's checks refuse the rest. The mode keeps only its own
-- place or link.
create function events.fields(input jsonb)
returns events.events
language plpgsql
stable
set search_path = ''
as $$
declare
  e events.events;
begin
  e.time_zone := fields.input ->> 'time_zone';
  if jsonb_typeof(fields.input) is distinct from 'object' or not exists (
    select from pg_catalog.pg_timezone_names z where z.name = e.time_zone
  ) then
    raise exception 'kv:invalid';
  end if;
  e.title := nullif(btrim(fields.input ->> 'title'), '');
  e.description := nullif(btrim(fields.input ->> 'description'), '');
  e.starts_at := events.parse_time(fields.input ->> 'starts_at', e.time_zone);
  e.ends_at := events.parse_time(fields.input ->> 'ends_at', e.time_zone);
  e.mode := fields.input ->> 'mode';
  e.place := case when e.mode = 'in_person' then nullif(btrim(fields.input ->> 'place'), '') end;
  e.online_url := case when e.mode = 'online'
                       then nullif(btrim(fields.input ->> 'online_url'), '') end;
  return e;
end
$$;

-- What the announcing post shows: no description and no link.
create function events.preview(e events.events)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'title', (e).title, 'starts_at', (e).starts_at, 'ends_at', (e).ends_at,
    'time_zone', (e).time_zone, 'mode', (e).mode, 'place', (e).place))
$$;

-- The text screening reads for an event's post (content.subject_texts).
create function events.screening_text(event uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select concat_ws(E'\n', e.title, e.description, e.place)
  from events.events e where e.event_id = screening_text.event
$$;

insert into content.subject_texts (subject_type, text_fn)
values ('event', 'events.screening_text(uuid)');

-- The events `ids` as `account` reads them, in the order given. The caller
-- has already kept only events whose post `account` may see.
create function events.event_rows(account uuid, ids uuid[])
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
    coalesce(e.account_id = event_rows.account, false)
  from unnest(event_rows.ids) with ordinality u (id, ord)
  join events.events e on e.event_id = u.id
  left join lateral content.author_card(e.organizer_actor_id, event_rows.account) c on true
  order by u.ord
$$;

-- Writes --------------------------------------------------------------------------------

-- Create an event as `acting_as` (input key; the caller or a page they
-- manage), optionally in a group (key `group`), and publish its announcing
-- post. Other keys: title, description, starts_at, ends_at, time_zone, mode,
-- place, online_url, content_language (of the post). A held term holds the
-- post, and `reason` says why. An event that is already over is refused.
create function events.create_event(account uuid, input jsonb)
returns table (event_id uuid, post_id uuid, state text, reason text)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  gate moderation.admission;
  held boolean;
  e events.events;
  posted record;
begin
  gate := moderation.admit('event', concat_ws(E'\n', create_event.input ->> 'title',
    create_event.input ->> 'description', create_event.input ->> 'place'));
  held := moderation.require(gate) = 'hold';

  e := events.fields(create_event.input);
  e.organizer_actor_id := coalesce(nullif(create_event.input ->> 'acting_as', '')::uuid,
                                   actors.actor_of(create_event.account));
  e.group_id := nullif(create_event.input ->> 'group', '')::uuid;
  if not coalesce(actors.can_act_as(create_event.account, e.organizer_actor_id), false)
     or (e.group_id is not null and not groups.can_post(create_event.account, e.group_id)) then
    raise exception 'kv:forbidden';
  end if;
  if events.ends(e.starts_at, e.ends_at) < now() then
    raise exception 'kv:invalid';
  end if;

  insert into events.events as x
    (organizer_actor_id, account_id, title, description, starts_at, ends_at, time_zone, mode,
     place, online_url, group_id)
  values (e.organizer_actor_id, create_event.account, e.title, e.description, e.starts_at,
          e.ends_at, e.time_zone, e.mode, e.place, e.online_url, e.group_id)
  returning x.* into e;

  select * into posted from content.publish_member_subject_post(
    create_event.account, e.organizer_actor_id, 'event', e.event_id, events.preview(e),
    e.group_id, create_event.input ->> 'content_language',
    case when held then gate.reason_code end);
  update events.events x set post_id = posted.post_id where x.event_id = e.event_id;

  perform kernel.emit('event.created', jsonb_build_object(
    'event_id', e.event_id, 'post_id', posted.post_id,
    'organizer_actor_id', e.organizer_actor_id, 'group_id', e.group_id));

  return query select e.event_id, posted.post_id, posted.state,
    case when held then gate.reason_code end;
exception
  when check_violation or not_null_violation or data_exception then
    raise exception 'kv:invalid';
end
$$;

-- Say the caller is going to an event they can see, or no longer going to
-- any event (seen or not: an RSVP can always be taken back). Idempotent: only
-- a change writes an RSVP and emits event.going. Going to a cancelled or
-- finished event is refused. Returns the going count.
-- posts_visible answers for auth.uid(), so `account` must be the caller.
create function events.set_going(account uuid, event uuid, going boolean)
returns integer
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  me uuid;
  e events.events;
begin
  perform moderation.require(moderation.admit('event'));
  if set_going.account is distinct from auth.uid() or set_going.going is null then
    raise exception 'kv:invalid';
  end if;
  me := actors.actor_of(set_going.account);
  select x.* into e from events.events x
  where x.event_id = set_going.event
    and (not set_going.going
         or exists (select from content.posts_visible p where p.post_id = x.post_id));
  if not found then
    raise exception 'kv:not_found';
  end if;

  if set_going.going then
    if e.state <> 'scheduled' or events.ends(e.starts_at, e.ends_at) < now() then
      raise exception 'kv:invalid';
    end if;
    insert into events.rsvps (event_id, actor_id) values (e.event_id, me) on conflict do nothing;
  else
    delete from events.rsvps r where r.event_id = e.event_id and r.actor_id = me;
  end if;
  if found then
    perform kernel.emit('event.going', jsonb_build_object(
      'event_id', e.event_id, 'actor_id', me, 'going', set_going.going));
  end if;
  return (select r.going_count from events.event_rows(set_going.account, array[e.event_id]) r);
end
$$;

-- Import an event (K86): one event per (source_key, external_id), organized
-- by the source's page `page_actor` and announced by one post from it. Input
-- keys as for create_event, less acting_as, group and content_language
-- (`lang` here). A changed event is updated in place and its post's preview
-- refreshed; the page stays the one that first imported it. Server only.
create function events.upsert_external(
  source_key text, external_id text, page_actor uuid, input jsonb, lang text
)
returns uuid
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  e events.events := events.fields(upsert_external.input);
  saved events.events;
begin
  if not exists (
    select from actors.actors a
    where a.actor_id = upsert_external.page_actor and a.kind = 'page' and a.status = 'active'
  ) then
    raise exception 'kv:invalid';
  end if;

  insert into events.events as x
    (organizer_actor_id, title, description, starts_at, ends_at, time_zone, mode, place,
     online_url, source_key, external_id)
  values (upsert_external.page_actor, e.title, e.description, e.starts_at, e.ends_at,
          e.time_zone, e.mode, e.place, e.online_url, upsert_external.source_key,
          upsert_external.external_id)
  on conflict (source_key, external_id) do update
  set title = excluded.title, description = excluded.description,
      starts_at = excluded.starts_at, ends_at = excluded.ends_at,
      time_zone = excluded.time_zone, mode = excluded.mode, place = excluded.place,
      online_url = excluded.online_url, updated_at = now()
  where (x.title, x.description, x.starts_at, x.ends_at, x.time_zone, x.mode, x.place,
         x.online_url)
        is distinct from (excluded.title, excluded.description, excluded.starts_at,
                          excluded.ends_at, excluded.time_zone, excluded.mode, excluded.place,
                          excluded.online_url)
  returning x.* into saved;

  if saved.event_id is null then
    -- Unchanged.
    return (select x.event_id from events.events x
            where x.source_key = upsert_external.source_key
              and x.external_id = upsert_external.external_id);
  elsif saved.post_id is null then
    update events.events x
    set post_id = content.publish_subject_post(
      saved.organizer_actor_id, 'event', saved.event_id, events.preview(saved),
      upsert_external.lang)
    where x.event_id = saved.event_id
    returning x.post_id into saved.post_id;
    perform kernel.emit('event.created', jsonb_build_object(
      'event_id', saved.event_id, 'post_id', saved.post_id,
      'organizer_actor_id', saved.organizer_actor_id));
  else
    perform content.refresh_subject_preview(
      saved.organizer_actor_id, 'event', saved.event_id, events.preview(saved));
    perform kernel.emit('event.changed', jsonb_build_object(
      'event_id', saved.event_id, 'post_id', saved.post_id));
  end if;
  return saved.event_id;
exception
  when check_violation or not_null_violation or data_exception then
    raise exception 'kv:invalid';
end
$$;

revoke execute on all functions in schema events from public, anon, authenticated;
grant execute on all functions in schema events to service_role;

-- api -------------------------------------------------------------------------------------

create function api.create_event(input jsonb)
returns table (event_id uuid, post_id uuid, state text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from events.create_event(auth.uid(), create_event.input);
end
$$;

create function api.set_going(event uuid, going boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return events.set_going(auth.uid(), set_going.event, set_going.going);
end
$$;

-- Upcoming events (not over, not cancelled) the caller may see, soonest
-- first, optionally of one mode and one group. (The row's mode is
-- event_mode: a column can't share the `mode` parameter's name.) The last row carries
-- next_cursor when another page follows.
create function api.list_events(mode text default null, "group" uuid default null,
  cursor text default null)
returns table (
  event_id uuid, post_id uuid, organizer_actor_id uuid, organizer_kind text,
  organizer_name text, organizer_avatar_media_id uuid, organizer_hidden boolean, title text,
  description text, starts_at timestamptz, ends_at timestamptz, time_zone text, event_mode text,
  place text, online_url text, group_id uuid, state text, going_count integer, going boolean,
  mine boolean, next_cursor text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  page_size constant integer := 20;
  after_at timestamptz := '-infinity';
  after_id uuid := '00000000-0000-0000-0000-000000000000';
  parts text[];
  ids uuid[];
  more boolean;
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform identity.require_participant(auth.uid());
  if list_events.mode not in ('online', 'in_person') then
    raise exception 'kv:invalid';
  end if;
  if list_events.cursor is not null then
    parts := regexp_match(list_events.cursor,
      '^(\d{1,18})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
    if parts is null then
      raise exception 'kv:invalid';
    end if;
    after_at := 'epoch'::timestamptz + parts[1]::bigint * interval '1 microsecond';
    after_id := parts[2]::uuid;
  end if;

  ids := array(
    select e.event_id
    from events.events e
    join content.posts_visible p on p.post_id = e.post_id
    where e.state = 'scheduled' and events.ends(e.starts_at, e.ends_at) >= now()
      and (list_events.mode is null or e.mode = list_events.mode)
      and (list_events."group" is null or e.group_id = list_events."group")
      and (e.starts_at, e.event_id) > (after_at, after_id)
    order by e.starts_at, e.event_id
    limit page_size + 1);
  more := cardinality(ids) > page_size;
  ids := ids[1:page_size];

  return query
  select r.*,
    case when more and r.event_id = ids[page_size]
      then (extract(epoch from r.starts_at) * 1000000)::bigint || '_' || r.event_id end
  from events.event_rows(auth.uid(), ids) r;
end
$$;

-- One event the caller may see (cancelled or over included), or no row.
create function api.get_event(event uuid)
returns table (
  event_id uuid, post_id uuid, organizer_actor_id uuid, organizer_kind text,
  organizer_name text, organizer_avatar_media_id uuid, organizer_hidden boolean, title text,
  description text, starts_at timestamptz, ends_at timestamptz, time_zone text, event_mode text,
  place text, online_url text, group_id uuid, state text, going_count integer, going boolean,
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
  perform identity.require_participant(auth.uid());
  return query select * from events.event_rows(auth.uid(), array(
    select e.event_id from events.events e
    join content.posts_visible p on p.post_id = e.post_id
    where e.event_id = get_event.event));
end
$$;

revoke execute on function
  api.create_event(jsonb), api.set_going(uuid, boolean), api.list_events(text, uuid, text),
  api.get_event(uuid)
from public, anon, authenticated;
grant execute on function
  api.create_event(jsonb), api.set_going(uuid, boolean), api.list_events(text, uuid, text),
  api.get_event(uuid)
to authenticated, service_role;

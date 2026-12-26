-- 0120 events wait for review like posts, and there is a daily limit on creating them.
--
-- * moderation.admit holds a post or comment for review while its author has a recent
--   warning. An event waits the same way now: a new one, and a change to its title,
--   description, place or link. The hold is the announcing post's, so the queue, screening
--   and publishing work as for any post (0092), and only the organizer sees the event until
--   it is published.
-- * api.create_event refuses (kv:rate_limited) once the account has made
--   moderation.limit_create_event_<tier> events in the period. The limit counts the events
--   made, not the action 'event', which going, changing and cancelling share: those have no
--   limit, so an event can always be called off.
-- * The people going to an event can't see it while a change to it waits, so the notice of the
--   change reached nobody. When its post is published they are told then (content asks the
--   function the events module registers in content.subject_texts, as it does for the text).
-- * The functions below are written out from their newest versions (0046, 0051, 0092); the
--   grants stay.

insert into kernel.config (key, value) values
  -- Placeholders: events one account can create in a day, by trust tier (0015).
  ('moderation.limit_create_event_low', '{"count": 3, "period_seconds": 86400}'),
  ('moderation.limit_create_event_new', '{"count": 10, "period_seconds": 86400}'),
  ('moderation.limit_create_event_standard', '{"count": 20, "period_seconds": 86400}')
on conflict (key) do nothing;

create index events_account on events.events (account_id, created_at) where account_id is not null;

-- Why an event's text waits, or null: admit's own hold, or its author's recent warning.
create function events.hold_reason(account uuid, gate moderation.admission)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when moderation.require(hold_reason.gate) = 'hold' then (hold_reason.gate).reason_code
    when moderation.trust_tier(hold_reason.account) = 'low' then 'held_for_review'
  end
$$;

-- Refuses another event once the account has made as many as its tier may in the period. The
-- lock makes two at once count each other.
create function events.require_under_limit(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  lim record;
begin
  select l.* into lim from moderation.limit_for(
    'create_event', moderation.trust_tier(require_under_limit.account)) l;
  if not found then
    return;
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('events.create:' || require_under_limit.account, 0));
  if (select count(*) from events.events e
      where e.account_id = require_under_limit.account
        and e.created_at > now() - make_interval(secs => lim.period_seconds)) >= lim.max_count then
    raise exception 'kv:rate_limited';
  end if;
end
$$;

create or replace function events.create_event(account uuid, input jsonb)
returns table (event_id uuid, post_id uuid, state text, reason text)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  gate moderation.admission;
  hold text;
  e events.events;
  posted record;
begin
  gate := moderation.admit('event', concat_ws(E'\n', create_event.input ->> 'title',
    create_event.input ->> 'description', create_event.input ->> 'place'));
  hold := events.hold_reason(create_event.account, gate);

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

  perform events.require_under_limit(create_event.account);

  insert into events.events as x
    (organizer_actor_id, account_id, title, description, starts_at, ends_at, time_zone, mode,
     place, online_url, group_id)
  values (e.organizer_actor_id, create_event.account, e.title, e.description, e.starts_at,
          e.ends_at, e.time_zone, e.mode, e.place, e.online_url, e.group_id)
  returning x.* into e;

  select * into posted from content.publish_member_subject_post(
    create_event.account, e.organizer_actor_id, 'event', e.event_id, events.preview(e),
    e.group_id, create_event.input ->> 'content_language', hold);
  update events.events x set post_id = posted.post_id where x.event_id = e.event_id;

  perform kernel.emit('event.created', jsonb_build_object(
    'event_id', e.event_id, 'post_id', posted.post_id,
    'organizer_actor_id', e.organizer_actor_id, 'group_id', e.group_id));

  return query select e.event_id, posted.post_id, posted.state, hold;
exception
  when check_violation or not_null_violation or data_exception then
    raise exception 'kv:invalid';
end
$$;

create or replace function events.update_event(account uuid, event uuid, patch jsonb)
returns table (event_id uuid, post_id uuid, state text, reason text)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  allowed constant text[] := array[
    'title', 'description', 'starts_at', 'ends_at', 'time_zone', 'mode', 'place', 'online_url'];
  gate moderation.admission;
  hold text;
  prior events.events;
  e events.events;
  review boolean;
  post_state text;
begin
  gate := moderation.admit('event', concat_ws(E'\n', update_event.patch ->> 'title',
    update_event.patch ->> 'description', update_event.patch ->> 'place'));
  hold := events.hold_reason(update_event.account, gate);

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

  -- A new link is no text to screen, so it counts only when the change is to wait.
  review := (e.title, e.description, e.place)
            is distinct from (prior.title, prior.description, prior.place)
    or (hold is not null and e.online_url is distinct from prior.online_url);
  post_state := content.revise_subject_post(e.post_id, events.preview(e), review, hold);

  perform kernel.emit('event.changed', jsonb_build_object(
    'event_id', e.event_id, 'post_id', e.post_id, 'organizer_actor_id', e.organizer_actor_id));

  return query select e.event_id, e.post_id, post_state,
    case when review then hold end;
exception
  when check_violation or not_null_violation or data_exception then
    raise exception 'kv:invalid';
end
$$;

-- Called after a subject's held post is published, with the subject's id; null: nothing to do.
alter table content.subject_texts add column released_fn regprocedure;

-- Tells the people going what changed while the event waited.
create function events.released(event uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  e events.events;
begin
  select x.* into e from events.events x where x.event_id = released.event;
  if events.ends(e.starts_at, e.ends_at) >= now()
     and exists (select from events.rsvps r where r.event_id = e.event_id) then
    perform kernel.emit(
      case e.state when 'cancelled' then 'event.cancelled' else 'event.changed' end,
      jsonb_build_object('event_id', e.event_id, 'post_id', e.post_id,
                         'organizer_actor_id', e.organizer_actor_id));
  end if;
end
$$;

revoke execute on function
  events.hold_reason(uuid, moderation.admission), events.require_under_limit(uuid),
  events.released(uuid)
from public, anon, authenticated;

update content.subject_texts set released_fn = 'events.released(uuid)' where subject_type = 'event';

create or replace function content.release_post(post uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  p content.posts;
  fn regprocedure;
begin
  update content.posts x set state = 'published', hold_reason = null
  where x.post_id = release_post.post and x.state = 'held'
  returning x.* into p;
  if not found then
    return false;
  end if;
  perform kernel.emit('post.published', jsonb_build_object(
    'post_id', p.post_id, 'author_actor_id', p.author_actor_id,
    'group_id', p.group_id, 'state', 'published'));
  select t.released_fn into fn from content.subject_texts t where t.subject_type = p.subject_type;
  if fn is not null then
    execute format('select %s($1)', fn::regproc) using p.subject_id;
  end if;
  return true;
end
$$;

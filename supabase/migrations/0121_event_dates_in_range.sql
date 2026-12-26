-- 0121 an event's dates are near today, and the events list pages over any date.
--
-- * An event starts at most events.max_days_ahead from now and at most
--   events.max_length_days ago, and lasts at most events.max_length_days. Anything else is
--   kv:invalid. One rule for every way an event is written: created, changed, or imported
--   (sources.record_events counts an event refused this way as skipped and goes on with the
--   rest). It looks at new and changed times only, so an event saved earlier can still be
--   edited. It is a trigger because it compares with now, which a table check can't.
-- * api.list_events' cursor (written out from 0046) takes a start before 1970, and reads
--   far dates to the microsecond, so no page is refused or skips a row.

insert into kernel.config (key, value) values
  -- The app's forms have the same numbers (EVENT_LIMITS in packages/events/src/form.ts).
  ('events.max_days_ahead', '730'),
  ('events.max_length_days', '31')
on conflict (key) do nothing;

create function events.check_times()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  longest interval := make_interval(days => kernel.config_int('events.max_length_days', 31));
begin
  if tg_op = 'UPDATE' and (new.starts_at, new.ends_at) is not distinct from (old.starts_at, old.ends_at)
  then
    return new;
  end if;
  if new.starts_at < now() - longest
     or new.starts_at > now() + make_interval(days => kernel.config_int('events.max_days_ahead', 730))
     or new.ends_at > new.starts_at + longest then
    raise exception 'kv:invalid';
  end if;
  return new;
end
$$;
revoke execute on function events.check_times() from public, anon, authenticated;

create trigger events_check_times
  before insert or update of starts_at, ends_at on events.events
  for each row execute function events.check_times();

create or replace function api.list_events(mode text default null, "group" uuid default null,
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
      '^(-?\d{1,18})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
    if parts is null then
      raise exception 'kv:invalid';
    end if;
    -- Whole hours first: one large multiple of a microsecond is rounded.
    begin
      after_at := 'epoch'::timestamptz + (parts[1]::bigint / 3600000000) * interval '1 hour'
                  + (parts[1]::bigint % 3600000000) * interval '1 microsecond';
    exception when datetime_field_overflow then
      raise exception 'kv:invalid';
    end;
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

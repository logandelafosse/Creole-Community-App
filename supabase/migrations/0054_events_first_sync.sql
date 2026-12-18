-- 0054 events first sync: the first events sync announces nothing (product
-- owner, 2026-12-18; deferred from K86 in the Arc 7 handover).
--
-- * A source's first sync is any events sync before it has completed one:
--   sources.sync_state.events_ok_at is null. A failed fetch, or a run the
--   database refuses (which rolls back whole), leaves it null, so the next run
--   is still the first. Clearing events_ok_at (a reset) makes the next run a
--   first sync again; events already imported are left as they are.
-- * In a first sync each new event is imported as before, post included (an
--   event is seen through its post, 0046), but the post is kept out of every
--   timeline: content.posts.in_feed is false. A later sync announces only
--   events it has not imported before; a known event is updated in place and
--   never announced afterwards, whatever its first post was.
-- * Domain events are unchanged: post.published and event.created still go
--   out for every new post and event (nothing routes them to members).
-- * The flag is only read by the timelines (Everyone, Following, an actor's
--   page). A subject post has no group, so group timelines are unchanged.

-- content ---------------------------------------------------------------------------------

alter table content.posts add column in_feed boolean not null default true;

-- As in 0019, plus in_feed (appended, so the view keeps its columns).
create or replace view content.posts_visible with (security_invoker = true) as
select p.post_id, p.author_actor_id, p.text, p.photo_media_ids, p.link_url, p.group_id,
  p.content_language, p.state, p.screening_state, p.subject_type, p.subject_id,
  p.subject_preview, p.created_at, p.edited_at, p.deleted_at, p.in_feed
from content.posts p
where content.visible_to((select auth.uid()), p);

-- As in 0019, plus in_feed: false keeps the new post out of the timelines.
-- An existing post is returned as it is.
drop function content.publish_subject_post(uuid, text, uuid, jsonb, text);
create function content.publish_subject_post(
  page_actor uuid, subject_type text, subject_id uuid, preview jsonb, lang text,
  in_feed boolean default true
)
returns uuid
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  new_id uuid;
begin
  if not exists (
    select from actors.actors a
    where a.actor_id = publish_subject_post.page_actor and a.kind = 'page' and a.status = 'active'
  ) then
    raise exception 'kv:invalid';
  end if;

  insert into content.posts as p
    (author_actor_id, content_language, subject_type, subject_id, subject_preview,
     screening_state, in_feed)
  values (publish_subject_post.page_actor, publish_subject_post.lang,
          publish_subject_post.subject_type, publish_subject_post.subject_id,
          publish_subject_post.preview, 'skipped', publish_subject_post.in_feed)
  on conflict (author_actor_id, subject_type, subject_id) where subject_id is not null
  do nothing
  returning p.post_id into new_id;

  if new_id is null then
    select p.post_id into new_id
    from content.posts p
    where p.author_actor_id = publish_subject_post.page_actor
      and p.subject_type = publish_subject_post.subject_type
      and p.subject_id = publish_subject_post.subject_id;
  else
    perform kernel.emit('post.published', jsonb_build_object(
      'post_id', new_id, 'author_actor_id', publish_subject_post.page_actor,
      'group_id', null, 'state', 'published'));
  end if;
  return new_id;
exception
  when check_violation or not_null_violation then
    raise exception 'kv:invalid';
end
$$;

revoke execute on function content.publish_subject_post(uuid, text, uuid, jsonb, text, boolean)
from public, anon, authenticated;
grant execute on function content.publish_subject_post(uuid, text, uuid, jsonb, text, boolean)
to service_role;

-- feed: as in 0028, plus `p.in_feed` ------------------------------------------------------------

create or replace function feed.everyone(before_at timestamptz, before_id uuid, n integer, cap integer)
returns table (post_id uuid, created_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select p.post_id, p.created_at
  from content.posts_visible p
  where p.state = 'published' and p.in_feed
    and (p.created_at, p.post_id) < (everyone.before_at, everyone.before_id)
    and (p.group_id is null or groups.is_public(p.group_id))
    -- The source cap (0: none): fewer than `cap` earlier articles by this page that UTC day.
    and (everyone.cap = 0
         or p.subject_type is distinct from 'article'
         or (select count(*) from (
               select from content.posts_visible q
               where q.author_actor_id = p.author_actor_id
                 and q.subject_type = 'article' and q.state = 'published'
                 and q.created_at >= date_trunc('day', p.created_at, 'UTC')
                 and (q.created_at, q.post_id) < (p.created_at, p.post_id)
               limit everyone.cap) earlier) < everyone.cap)
  order by p.created_at desc, p.post_id desc
  limit everyone.n
$$;

create or replace function feed.following(
  followees uuid[], joined uuid[], me uuid, before_at timestamptz, before_id uuid, n integer
)
returns table (post_id uuid, created_at timestamptz)
language sql
stable
set search_path = ''
set enable_bitmapscan = off
as $$
  select t.post_id, t.created_at
  from (
    (select p.post_id, p.created_at
     from content.posts_visible p
     where cardinality(following.followees) + cardinality(following.joined) > 30
       and p.state = 'published' and p.in_feed
       and (p.author_actor_id = any(following.followees) or p.group_id = any(following.joined))
       and (p.created_at, p.post_id) < (following.before_at, following.before_id)
     order by p.created_at desc, p.post_id desc
     limit following.n)
    union
    -- Skip followees hidden from me or inactive; joined groups have their own read.
    select s.post_id, s.created_at
    from unnest(following.followees) f (actor)
    cross join lateral (
      select p.post_id, p.created_at
      from content.posts_visible p
      where p.author_actor_id = f.actor and p.state = 'published' and p.in_feed
        and (p.group_id is null or groups.is_public(p.group_id))
        and (p.created_at, p.post_id) < (following.before_at, following.before_id)
      order by p.created_at desc
      fetch first (following.n) rows with ties) s
    where cardinality(following.followees) + cardinality(following.joined) <= 30
      and exists (select from actors.actors a where a.actor_id = f.actor and a.status = 'active')
      and not coalesce(graph.hidden_between(following.me, f.actor), true)
    union
    select s.post_id, s.created_at
    from unnest(following.joined) g (grp)
    cross join lateral (
      select p.post_id, p.created_at
      from content.posts_visible p
      where p.group_id = g.grp and p.state = 'published' and p.in_feed
        and (p.created_at, p.post_id) < (following.before_at, following.before_id)
      order by p.created_at desc
      fetch first (following.n) rows with ties) s
    where cardinality(following.followees) + cardinality(following.joined) <= 30
    union
    (select p.post_id, p.created_at
     from content.posts_visible p
     where p.author_actor_id = following.me and p.in_feed
       and (p.created_at, p.post_id) < (following.before_at, following.before_id)
     order by p.created_at desc, p.post_id desc
     limit following.n)
  ) t
  order by t.created_at desc, t.post_id desc
  limit following.n
$$;

create or replace function feed.actor_posts(actor uuid, before_at timestamptz, before_id uuid, n integer)
returns table (post_id uuid, created_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select p.post_id, p.created_at
  from content.posts_visible p
  where p.author_actor_id = actor_posts.actor and p.in_feed
    and (p.created_at, p.post_id) < (actor_posts.before_at, actor_posts.before_id)
  order by p.created_at desc, p.post_id desc
  limit actor_posts.n
$$;

-- events: as in 0046, plus announce (false: the new event's post stays out of the feed) -------

drop function events.upsert_external(text, text, uuid, jsonb, text);
create function events.upsert_external(
  source_key text, external_id text, page_actor uuid, input jsonb, lang text,
  announce boolean default true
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
      upsert_external.lang, upsert_external.announce)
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

revoke execute on function events.upsert_external(text, text, uuid, jsonb, text, boolean)
from public, anon, authenticated;
grant execute on function events.upsert_external(text, text, uuid, jsonb, text, boolean)
to service_role;

-- sources: as in 0050, announcing only once the source has completed an events sync ------------

create or replace function sources.record_events(source_key text, items jsonb, error text)
returns table (synced integer, past integer, skipped integer)
language plpgsql
set search_path = ''
as $$
declare
  src sources.sources;
  item jsonb;
  ext_id text;
  tz text;
  lang text := 'en';
  announce boolean;
begin
  select * into src from sources.sources s where s.source_key = record_events.source_key;
  if not found then
    raise exception 'kv:not_found';
  end if;
  synced := 0; past := 0; skipped := 0;
  if record_events.error is not null then
    insert into sources.sync_state as st (source_key, events_error)
    values (record_events.source_key, left(record_events.error, 2000))
    on conflict on constraint sync_state_pkey do update set events_error = excluded.events_error;
    return next;
    return;
  end if;
  if not exists (
    select from actors.actors a where a.actor_id = src.page_actor_id and a.status = 'active'
  ) then
    raise exception 'kv:not_active';
  end if;
  if jsonb_typeof(record_events.items) is distinct from 'array' then
    raise exception 'kv:invalid';
  end if;
  if src.config ->> 'content_language' in ('en', 'fr', 'lou') then
    lang := src.config ->> 'content_language';
  end if;
  -- The first sync (none completed yet) imports without announcing.
  announce := exists (
    select from sources.sync_state st
    where st.source_key = record_events.source_key and st.events_ok_at is not null);

  for item in select e.value from jsonb_array_elements(record_events.items) e loop
    ext_id := btrim(item ->> 'external_id');
    if jsonb_typeof(item) <> 'object' or coalesce(length(ext_id), 0) not between 1 and 500 then
      skipped := skipped + 1;
      continue;
    end if;
    begin
      tz := item ->> 'time_zone';
      if events.ends(events.parse_time(item ->> 'starts_at', tz),
                     events.parse_time(item ->> 'ends_at', tz)) <= now() then
        past := past + 1;
        continue;
      end if;
      perform events.upsert_external(src.source_key, ext_id, src.page_actor_id,
                                     item - 'external_id', lang, announce);
      synced := synced + 1;
    exception
      when raise_exception then
        if sqlerrm <> 'kv:invalid' then
          raise;
        end if;
        skipped := skipped + 1;
    end;
  end loop;

  insert into sources.sync_state as st (source_key, events_ok_at, events_error)
  values (record_events.source_key, now(), null)
  on conflict on constraint sync_state_pkey do update set events_ok_at = now(), events_error = null;
  return next;
end
$$;

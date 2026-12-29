-- 0158 story versions: a source can have several feeds, and a story that its publisher
-- prints in more than one language is stored once, with one version per language.
--
-- * sources.feeds has one row per feed: its language, its section and its adapter.
--   api.sync_feed (service only) takes one read of one feed.
-- * An item finds its story by (feed, external_id), then by its pair key, which is
--   section_code || '/' || slug (without a slug, the external_id), then an article that
--   sources.ingest_articles stored under its external_id, which the feed takes over with its
--   post. Otherwise it is a new story, and the source's page publishes one post for it. A
--   second language joins the story quietly: same post, same comments, no event.
-- * The language a story is first seen in is its primary one (articles.language, and the
--   post's content_language), until that version is gone and another is not: then the oldest
--   one left takes its place, for good. The old columns of sources.articles copy that version, so
--   sources.ingest_articles, api.list_articles and older app builds work as before; only
--   external_id stays as first seen. The post's preview adds
--   versions: {"<language>": {headline, teaser, url, image_url, published_at, section_name}}.
-- * Kept out of the timelines (posts.in_feed is false): every story of a feed's first good
--   read, stories older than sources.announce_max_age_days, and feeds with announce off.
--   Nothing announces a known story later.
-- * Gone: a full read that lacks a version but holds an older item. The newest page of a feed
--   may leave out old items, so the oldest item, and the only item of a feed, never count as
--   gone. The answer's etag isn't kept while a story is newly missing, so the next read is
--   full too. Once two such reads in a row lack every version, the story is withdrawn: its post
--   leaves the timelines and api.list_articles, and its comments stay. It comes back with the
--   in_feed it had. A version two reads have lacked leaves the preview's versions.
-- * Metadata only, as in 0042: only the named keys of an item are read, never a body.
--
-- Security summary: three new tables with RLS on and no policy, service role only. Every new
-- function is for the service role only. api.list_articles returns the same columns and leaves
-- out withdrawn stories. Not scheduled yet: no feed is registered here.

insert into kernel.config (key, value) values ('sources.announce_max_age_days', '7')
on conflict (key) do nothing;

-- Tables --------------------------------------------------------------------------------

create table sources.feeds (
  feed_id uuid primary key default gen_random_uuid(),
  source_key text not null references sources.sources (source_key) on delete cascade,
  feed_url text not null unique check (feed_url ~ '^https://\S+$' and length(feed_url) <= 2048),
  -- As content.posts.content_language (0086).
  language text not null check (language in ('en', 'fr', 'lou', 'es')),
  section_code text not null check (section_code ~ '^[a-z][a-z0-9_]{0,39}$'),
  -- The publisher's own word for the section, in this language.
  section_name text not null check (length(btrim(section_name)) between 1 and 100),
  "position" integer not null default 0,
  adapter text not null default 'rss' check (adapter in ('rss', 'jou_jordi')),
  state text not null default 'paused' check (state in ('paused', 'active')),
  announce boolean not null default true,
  interval_minutes integer not null default 60 check (interval_minutes between 1 and 10080),
  created_at timestamptz not null default now(),
  -- So a story's version in a language always comes from one feed.
  unique (source_key, language, section_code)
);

create table sources.feed_state (
  feed_id uuid primary key references sources.feeds (feed_id) on delete cascade,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  last_error text check (length(last_error) <= 2000),
  failures integer not null default 0,
  etag text,
  last_modified text,
  last_item_count integer,
  -- The first good read, which announced nothing.
  backfilled_at timestamptz
);

-- Null pair_key and language: an article from sources.ingest_articles.
alter table sources.articles
  add column pair_key text check (length(pair_key) <= 600),
  add column language text,
  add column withdrawn_at timestamptz,
  -- The post's in_feed when the story was withdrawn.
  add column withdrawn_in_feed boolean;
create unique index articles_pair on sources.articles (source_key, pair_key);

create table sources.article_versions (
  article_id uuid not null references sources.articles (article_id) on delete cascade,
  language text not null,
  feed_id uuid not null references sources.feeds (feed_id),
  external_id text not null check (length(external_id) between 1 and 500),
  headline text not null check (length(btrim(headline)) between 1 and 500),
  teaser text check (length(teaser) <= 1000),
  url text not null check (url ~ '^https?://\S+$' and length(url) <= 2048),
  image_url text check (image_url ~ '^https?://\S+$' and length(image_url) <= 2048),
  published_at timestamptz not null,
  first_seen_at timestamptz not null default now(),
  gone_at timestamptz,
  -- Reads in a row that lacked it, counted to 2.
  missed_reads integer not null default 0,
  primary key (article_id, language),
  unique (feed_id, external_id)
);

-- The old path leaves a feed's story alone: sources.ingest_articles counts it as unchanged.
create function sources.keep_feed_story()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select from sources.articles a
             where a.source_key = new.source_key and a.external_id = new.external_id
               and a.pair_key is not null) then
    return null;
  end if;
  return new;
end
$$;
-- Before the insert, so its "on conflict do update" never runs.
create trigger keep_feed_story before insert on sources.articles
for each row when (new.pair_key is null) execute function sources.keep_feed_story();

alter table sources.feeds enable row level security;
alter table sources.feed_state enable row level security;
alter table sources.article_versions enable row level security;
revoke all on sources.feeds, sources.feed_state, sources.article_versions
from public, anon, authenticated;
grant select, insert, update, delete on sources.feeds, sources.feed_state, sources.article_versions
to service_role;

-- Content: take a subject's post out of the timelines, or put it back -------------------------

-- Returns the in_feed the post had, or null when there is no post. Server only.
create function content.switch_subject_in_feed(
  page_actor uuid, subject_type text, subject_id uuid, in_feed boolean
)
returns boolean
language sql
set search_path = ''
as $$
  with old as (
    select p.post_id, p.in_feed
    from content.posts p
    where p.author_actor_id = switch_subject_in_feed.page_actor
      and p.subject_type = switch_subject_in_feed.subject_type
      and p.subject_id = switch_subject_in_feed.subject_id
    for update
  )
  update content.posts p
  set in_feed = switch_subject_in_feed.in_feed
  from old
  where p.post_id = old.post_id
  returning old.in_feed
$$;

-- The post's own language, when its subject's changes. Server only.
create function content.switch_subject_language(
  page_actor uuid, subject_type text, subject_id uuid, lang text
)
returns void
language sql
set search_path = ''
as $$
  update content.posts p
  set content_language = switch_subject_language.lang
  where p.author_actor_id = switch_subject_language.page_actor
    and p.subject_type = switch_subject_language.subject_type
    and p.subject_id = switch_subject_language.subject_id
    and p.state <> 'deleted' and p.content_language <> switch_subject_language.lang
$$;

-- Feeds ---------------------------------------------------------------------------------

-- What a story's post shows: the primary version, then every version by language.
create function sources.story_preview(article_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'headline', a.headline, 'teaser', a.teaser, 'author', a.author,
    'published_at', a.published_at, 'image_url', a.image_url, 'section', a.section,
    'url', a.url,
    'versions', (
      select jsonb_object_agg(v.language, jsonb_build_object(
        'headline', v.headline, 'teaser', v.teaser, 'url', v.url, 'image_url', v.image_url,
        'published_at', v.published_at, 'section_name', f.section_name))
      from sources.article_versions v
      join sources.feeds f on f.feed_id = v.feed_id
      where v.article_id = a.article_id and (v.missed_reads < 2 or a.withdrawn_at is not null))))
  from sources.articles a
  where a.article_id = story_preview.article_id
$$;

-- Brings the post up to date. A primary version that is gone first gives its place to one that
-- isn't, so that nothing opens a dead link; the author, which versions don't have, stays.
create function sources.refresh_story(article_id uuid)
returns void
language sql
set search_path = ''
as $$
  update sources.articles a
  set language = v.language, headline = v.headline, teaser = v.teaser, url = v.url,
      image_url = v.image_url, published_at = v.published_at, updated_at = now()
  from (select l.* from sources.article_versions l
        where l.article_id = refresh_story.article_id and l.missed_reads < 2
        order by l.first_seen_at, l.language limit 1) v
  where a.article_id = v.article_id and not exists (
    select from sources.article_versions p
    where p.article_id = a.article_id and p.language = a.language and p.missed_reads < 2);

  select content.switch_subject_language(s.page_actor_id, 'article', a.article_id, a.language),
    content.refresh_subject_preview(
      s.page_actor_id, 'article', a.article_id, sources.story_preview(a.article_id))
  from sources.articles a
  join sources.sources s on s.source_key = a.source_key
  where a.article_id = refresh_story.article_id
$$;

-- Adds a feed, paused, or changes the one its source has for that language and section,
-- which keeps its state. A new address starts again: its first good read announces nothing.
create function sources.register_feed(
  source_key text, feed_url text, language text, section_code text, section_name text,
  adapter text default 'rss', announce boolean default true, "position" integer default 0,
  interval_minutes integer default 60
)
returns uuid
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  old sources.feeds;
  id uuid;
begin
  select * into old from sources.feeds f
  where f.source_key = register_feed.source_key and f.language = register_feed.language
    and f.section_code = register_feed.section_code;
  insert into sources.feeds as f
    (source_key, feed_url, language, section_code, section_name, adapter, announce, "position",
     interval_minutes)
  values (register_feed.source_key, register_feed.feed_url, register_feed.language,
          register_feed.section_code, register_feed.section_name, register_feed.adapter,
          register_feed.announce, register_feed."position", register_feed.interval_minutes)
  on conflict (source_key, language, section_code) do update
  set feed_url = excluded.feed_url, section_name = excluded.section_name,
      adapter = excluded.adapter, announce = excluded.announce, "position" = excluded."position",
      interval_minutes = excluded.interval_minutes
  returning f.feed_id into id;

  if old.feed_url is distinct from register_feed.feed_url then
    insert into sources.feed_state as st (feed_id) values (id)
    on conflict (feed_id) do update set etag = null, last_modified = null, backfilled_at = null;
  end if;
  if old.section_name <> register_feed.section_name then
    perform sources.refresh_story(v.article_id)
    from sources.article_versions v where v.feed_id = id;
  end if;
  return id;
exception
  when integrity_constraint_violation then
    raise exception 'kv:invalid';
end
$$;

-- 'paused' or 'active'. A paused feed's reads are refused.
create function sources.switch_feed(feed_id uuid, state text)
returns void
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
begin
  update sources.feeds f set state = switch_feed.state
  where f.feed_id = switch_feed.feed_id;
  if not found then
    raise exception 'kv:not_found';
  end if;
exception
  when check_violation or not_null_violation then
    raise exception 'kv:invalid';
end
$$;

-- Stores one item of a feed. `seen` is every external_id of this read; `announce` lets a new
-- story into the timelines. Returns 'ingested' (a new story), 'updated' or 'unchanged', and
-- raises for an item it can't use.
create function sources.record_feed_item(
  feed sources.feeds, page_actor uuid, item jsonb, seen text[], announce boolean
)
returns text
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  ext_id text := btrim(item ->> 'external_id');
  head text := left(btrim(item ->> 'headline'), 500);
  link text := btrim(item ->> 'url');
  short text := left(nullif(btrim(item ->> 'teaser'), ''), 1000);
  writer text := left(nullif(btrim(item ->> 'author'), ''), 200);
  img text := btrim(item ->> 'image_url');
  pub_at timestamptz := (item ->> 'published_at')::timestamptz;
  key text;
  story uuid;
  ver sources.article_versions;
  changed boolean;
begin
  if coalesce(head, '') = '' or link is null then
    raise exception 'kv:invalid';
  end if;
  if img !~ '^https?://\S+$' or length(img) > 2048 then
    img := null;
  end if;
  -- A date still to come is not one: the day it was first seen counts until then.
  if pub_at > now() then
    pub_at := null;
  end if;

  select * into ver from sources.article_versions v
  where v.feed_id = feed.feed_id and v.external_id = ext_id;
  story := ver.article_id;
  if story is null then
    key := feed.section_code || '/' || coalesce(nullif(btrim(item ->> 'slug'), ''), ext_id);
    select a.article_id into story from sources.articles a
    where a.source_key = feed.source_key and a.pair_key = key;
    select * into ver from sources.article_versions v
    where v.article_id = story and v.language = feed.language;
    -- Another item has the slug. One of this very read, or one from more than 30 days before,
    -- is another article, whose words and comments must stay its own: this one gets a key
    -- from its id. Otherwise the publisher replaced the item, and it is the same story.
    if ver.external_id = any(seen) or pub_at > ver.published_at + interval '30 days' then
      key := feed.section_code || '/' || feed.feed_id || '/' || ext_id;
      story := null;
    end if;
  end if;

  if story is null then
    update sources.articles a
    set pair_key = key, language = feed.language, section = feed.section_code
    where a.source_key = feed.source_key and a.external_id = ext_id and a.pair_key is null
    returning a.article_id into story;
  end if;

  if story is null then
    insert into sources.articles as a
      (source_key, external_id, headline, teaser, author, published_at, image_url, section, url,
       pair_key, language)
    values (feed.source_key,
            -- Two feeds of a source may use the same ids.
            case when exists (select from sources.articles o
                              where o.source_key = feed.source_key and o.external_id = ext_id)
                 then feed.feed_id || ':' || ext_id else ext_id end,
            head, short, writer, coalesce(pub_at, now()), img, feed.section_code, link,
            key, feed.language)
    returning a.article_id into story;
    insert into sources.article_versions
      (article_id, language, feed_id, external_id, headline, teaser, url, image_url, published_at)
    values (story, feed.language, feed.feed_id, ext_id, head, short, link, img,
            coalesce(pub_at, now()));
    update sources.articles a
    set post_id = content.publish_subject_post(
      page_actor, 'article', story, sources.story_preview(story), feed.language,
      announce and a.published_at > now() - make_interval(
        days => kernel.config_int('sources.announce_max_age_days', 7)))
    where a.article_id = story;
    return 'ingested';
  end if;

  insert into sources.article_versions as v
    (article_id, language, feed_id, external_id, headline, teaser, url, image_url, published_at)
  values (story, feed.language, feed.feed_id, ext_id, head, short, link, img,
          coalesce(pub_at, now()))
  on conflict (article_id, language) do update
  set external_id = excluded.external_id, headline = excluded.headline,
      teaser = excluded.teaser, url = excluded.url, image_url = excluded.image_url,
      published_at = coalesce(pub_at, v.published_at), gone_at = null, missed_reads = 0
  where (v.external_id, v.headline, v.teaser, v.url, v.image_url, v.published_at, v.missed_reads)
        is distinct from (excluded.external_id, excluded.headline, excluded.teaser, excluded.url,
                          excluded.image_url, coalesce(pub_at, v.published_at), 0);
  changed := found;

  update sources.articles a
  set headline = head, teaser = short, author = writer, url = link, image_url = img,
      published_at = coalesce(pub_at, a.published_at), updated_at = now()
  where a.article_id = story and a.language = feed.language
    and (a.headline, a.teaser, a.author, a.url, a.image_url, a.published_at)
        is distinct from (head, short, writer, link, img, coalesce(pub_at, a.published_at));
  changed := changed or found;

  if changed then
    perform content.switch_subject_in_feed(page_actor, 'article', story, a.withdrawn_in_feed)
    from sources.articles a
    where a.article_id = story and a.withdrawn_in_feed is not null;
    update sources.articles a set withdrawn_at = null, withdrawn_in_feed = null
    where a.article_id = story and a.withdrawn_at is not null;
    if found then
      perform kernel.emit('article.returned', jsonb_build_object('article_id', story));
    end if;
    perform sources.refresh_story(story);
  end if;
  return case when changed then 'updated' else 'unchanged' end;
end
$$;

-- Counts the versions a full read lacks, and withdraws the stories with none left. Returns
-- whether a version is newly missing, so that the next read must be full too. An item without
-- an id (a null in `seen`) could be any story, so then `<> all(seen)` is true for none.
-- Known limit: "older" goes by the publisher's dates, so a story whose date was moved back past
-- the window's oldest item, or an old one left out while an older one stays, can be withdrawn
-- while it is still online. It returns when a read has it again.
create function sources.record_missing(feed sources.feeds, page_actor uuid, seen text[])
returns boolean
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  story uuid;
  misses integer;
  newly boolean := false;
begin
  -- Seen, though perhaps skipped: the two reads must be in a row.
  update sources.article_versions v set missed_reads = 0, gone_at = null
  where v.feed_id = feed.feed_id and v.external_id = any(seen) and v.missed_reads = 1;

  for story, misses in
    with missed as (
      update sources.article_versions v
      set missed_reads = v.missed_reads + 1, gone_at = coalesce(v.gone_at, now())
      where v.feed_id = feed.feed_id and v.external_id <> all(seen) and v.missed_reads < 2
        and v.published_at > (
          select min(o.published_at) from sources.article_versions o
          where o.feed_id = feed.feed_id and o.external_id = any(seen))
      returning v.article_id, v.missed_reads)
    select m.article_id, m.missed_reads from missed m
  loop
    if misses = 1 then
      newly := true;
      continue;
    end if;
    update sources.articles a
    set withdrawn_at = now(),
        withdrawn_in_feed = content.switch_subject_in_feed(page_actor, 'article', story, false)
    where a.article_id = story and not exists (
      select from sources.article_versions v where v.article_id = story and v.missed_reads < 2);
    if found then
      perform kernel.emit('article.withdrawn', jsonb_build_object('article_id', story));
    end if;
    perform sources.refresh_story(story);
  end loop;
  return newly;
end
$$;

-- Records one read of a feed: a good one (items), one the publisher answered with "not
-- modified", which changes no story, or a failed one by its code. An item that can't be used
-- is counted as skipped and the rest go in. Raises kv:not_found for an unknown feed,
-- kv:not_active for a paused one or an inactive page, and kv:invalid when items is no array.
create function sources.record_feed_sync(
  feed_id uuid, items jsonb, error text default null, etag text default null,
  last_modified text default null, not_modified boolean default false
)
returns table (ingested integer, updated integer, unchanged integer, skipped integer)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  feed sources.feeds;
  page_actor uuid;
  item jsonb;
  seen text[];
  announce boolean;
  newly_missing boolean;
begin
  -- One read of a source at a time: two languages of a new story may arrive together.
  perform from sources.sources s
  where s.source_key = (
    select f.source_key from sources.feeds f where f.feed_id = record_feed_sync.feed_id)
  for no key update;
  if not found then
    raise exception 'kv:not_found';
  end if;
  select * into feed from sources.feeds f where f.feed_id = record_feed_sync.feed_id;
  select a.actor_id into page_actor
  from sources.sources s
  join actors.actors a on a.actor_id = s.page_actor_id and a.status = 'active'
  where s.source_key = feed.source_key;
  if page_actor is null or feed.state <> 'active' then
    raise exception 'kv:not_active';
  end if;

  ingested := 0; updated := 0; unchanged := 0; skipped := 0;
  if record_feed_sync.error is not null then
    update sources.feed_state st
    set last_run_at = now(), last_error = left(record_feed_sync.error, 2000),
        failures = st.failures + 1
    where st.feed_id = feed.feed_id;
    return next;
    return;
  end if;

  if record_feed_sync.not_modified then
    update sources.feed_state st
    set last_run_at = now(), last_ok_at = now(), last_error = null, failures = 0
    where st.feed_id = feed.feed_id;
    return next;
    return;
  end if;

  if jsonb_typeof(record_feed_sync.items) is distinct from 'array' then
    raise exception 'kv:invalid';
  end if;
  select feed.announce and st.backfilled_at is not null into announce
  from sources.feed_state st where st.feed_id = feed.feed_id;
  seen := array(select nullif(btrim(e.value ->> 'external_id'), '')
                from jsonb_array_elements(record_feed_sync.items) e);
  for item in select e.value from jsonb_array_elements(record_feed_sync.items) e loop
    begin
      case sources.record_feed_item(feed, page_actor, item, seen, announce)
        when 'ingested' then ingested := ingested + 1;
        when 'updated' then updated := updated + 1;
        else unchanged := unchanged + 1;
      end case;
    exception
      when data_exception or integrity_constraint_violation or raise_exception then
        if sqlstate = 'P0001' and sqlerrm <> 'kv:invalid' then
          raise;
        end if;
        skipped := skipped + 1;
    end;
  end loop;
  newly_missing := sources.record_missing(feed, page_actor, seen);

  update sources.feed_state st
  set last_run_at = now(), last_ok_at = now(), last_error = null, failures = 0,
      -- Without them the next answer is full, never "not modified": a story newly missing
      -- needs that second read.
      etag = case when not newly_missing then record_feed_sync.etag end,
      last_modified = case when not newly_missing then record_feed_sync.last_modified end,
      last_item_count = jsonb_array_length(record_feed_sync.items),
      -- A read without a story to store isn't the first good one.
      backfilled_at = case when ingested + updated + unchanged > 0
                           then coalesce(st.backfilled_at, now()) else st.backfilled_at end
  where st.feed_id = feed.feed_id;
  return next;
end
$$;

-- api -------------------------------------------------------------------------------------

-- Server only, for sync-sources: one read of one feed.
create function api.sync_feed(
  feed_id uuid, items jsonb, error text default null, etag text default null,
  last_modified text default null, not_modified boolean default false
)
returns table (ingested integer, updated integer, unchanged integer, skipped integer)
language sql
set search_path = ''
as $$
  select * from sources.record_feed_sync(sync_feed.feed_id, sync_feed.items, sync_feed.error,
    sync_feed.etag, sync_feed.last_modified, sync_feed.not_modified)
$$;

-- As in 0042, without withdrawn stories.
create or replace function api.list_articles(section text default null, cursor text default null)
returns table (
  article_id uuid, post_id uuid, source_key text, headline text, teaser text, author text,
  published_at timestamptz, image_url text, section_code text, url text, next_cursor text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  page_size constant integer := 20;
  before_at timestamptz := 'infinity';
  before_id uuid := 'ffffffff-ffff-ffff-ffff-ffffffffffff';
  ids uuid[];
  more boolean;
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform identity.require_participant(auth.uid());
  if list_articles.cursor is not null then
    select c.at, c.id into before_at, before_id from feed.decode_cursor(list_articles.cursor) c;
  end if;

  ids := array(
    select a.article_id
    from sources.articles a
    join content.posts_visible p on p.post_id = a.post_id
    where a.withdrawn_at is null
      and (list_articles.section is null or a.section = list_articles.section)
      and (a.published_at, a.article_id) < (before_at, before_id)
    order by a.published_at desc, a.article_id desc
    limit page_size + 1);
  more := cardinality(ids) > page_size;
  ids := ids[1:page_size];

  return query
  select a.article_id, a.post_id, a.source_key, a.headline, a.teaser, a.author, a.published_at,
    a.image_url, a.section, a.url,
    case when more and u.ord = page_size then feed.encode_cursor(a.published_at, a.article_id) end
  from unnest(ids) with ordinality u (article_id, ord)
  join sources.articles a on a.article_id = u.article_id
  order by u.ord;
end
$$;

revoke execute on function
  content.switch_subject_in_feed(uuid, text, uuid, boolean),
  content.switch_subject_language(uuid, text, uuid, text), sources.story_preview(uuid),
  sources.refresh_story(uuid),
  sources.register_feed(text, text, text, text, text, text, boolean, integer, integer),
  sources.switch_feed(uuid, text),
  sources.record_feed_item(sources.feeds, uuid, jsonb, text[], boolean),
  sources.record_missing(sources.feeds, uuid, text[]),
  sources.record_feed_sync(uuid, jsonb, text, text, text, boolean),
  api.sync_feed(uuid, jsonb, text, text, text, boolean)
from public, anon, authenticated;
grant execute on function
  content.switch_subject_in_feed(uuid, text, uuid, boolean),
  content.switch_subject_language(uuid, text, uuid, text), sources.story_preview(uuid),
  sources.refresh_story(uuid),
  sources.register_feed(text, text, text, text, text, text, boolean, integer, integer),
  sources.switch_feed(uuid, text),
  sources.record_feed_item(sources.feeds, uuid, jsonb, text[], boolean),
  sources.record_missing(sources.feeds, uuid, text[]),
  sources.record_feed_sync(uuid, jsonb, text, text, text, boolean),
  api.sync_feed(uuid, jsonb, text, text, text, boolean)
to service_role;

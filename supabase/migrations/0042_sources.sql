-- 0042 sources (K73): outside pipelines that publish as a page (spec 4.14).
--
-- * A source is bound to one page actor. Its config holds, as data, the map
--   from the source's section names to section codes (the names are Jou
--   Jordi's own, shown as supplied, never UI labels) and the content language
--   of its posts: `content_language` (the default) and `languages` (the
--   feed's language tag -> en, fr or lou).
-- * An article is metadata only: headline, teaser, author, date, image,
--   section and link. The body is never stored; ingest reads only the named
--   keys of an item, so a `body` or `content` key is dropped.
-- * sources.ingest_articles (service role) upserts by (source_key,
--   external_id). A new article publishes one subject post of type 'article'
--   from the source's page through content.publish_subject_post; a changed
--   one updates its row and refreshes the post's subject_preview. Malformed
--   items are counted as skipped and the rest of the batch goes in.
-- * The Jou Jordi source is registered here, bound to an unclaimed
--   organization page made by actors.upsert_organization ('jou_jordi',
--   'jou_jordi'), so the sync (K75) needs no setup step and finds the same
--   page by its key. sources.register_source binds later sources the same way.
-- * The source cap (0028) now counts only articles by pages bound to a
--   source; another page's articles are not capped.
-- * Reports on an article's post are reports on the post (subject type
--   'post'), so no subject type is registered here.
--
-- Placeholders until decision K74: the subscribe link (kernel.config
-- 'sources.subscribe_url') and Jou Jordi's default content language.

create schema if not exists sources;
revoke all on schema sources from public, anon, authenticated;
grant usage on schema sources to service_role;

alter default privileges in schema sources revoke execute on functions from public;
alter default privileges in schema sources revoke execute on functions from anon, authenticated;

insert into kernel.config (key, value)
values ('sources.subscribe_url', '"https://example.com/jou-jordi/subscribe"')
on conflict (key) do nothing;

-- Tables --------------------------------------------------------------------------------

create table sources.sources (
  source_key text primary key check (source_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  page_actor_id uuid not null unique references actors.actors (actor_id) on delete cascade,
  kind text not null check (kind in ('rss', 'import')),
  config jsonb not null default '{}' check (jsonb_typeof(config) = 'object'),
  created_at timestamptz not null default now()
);

create table sources.articles (
  article_id uuid primary key default gen_random_uuid(),
  source_key text not null references sources.sources (source_key) on delete cascade,
  external_id text not null check (length(external_id) between 1 and 500),
  headline text not null check (length(btrim(headline)) between 1 and 500),
  teaser text check (length(teaser) <= 1000),
  author text check (length(author) <= 200),
  published_at timestamptz not null,
  image_url text check (image_url ~ '^https?://\S+$' and length(image_url) <= 2048),
  -- A section code (news, press, literature, music, podcast, recipe), or null.
  section text check (section ~ '^[a-z][a-z0-9_]*$'),
  url text not null check (url ~ '^https?://\S+$' and length(url) <= 2048),
  post_id uuid references content.posts (post_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_key, external_id)
);
create index articles_newest on sources.articles (published_at desc, article_id desc);
create index articles_section on sources.articles (section, published_at desc, article_id desc);

create table sources.sync_state (
  source_key text primary key references sources.sources (source_key) on delete cascade,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  cursor text,
  last_error text check (length(last_error) <= 2000)
);

-- Server only: members read articles through api.list_articles.
alter table sources.sources enable row level security;
alter table sources.articles enable row level security;
alter table sources.sync_state enable row level security;
revoke all on all tables in schema sources from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema sources to service_role;

-- Content: refresh a subject post's preview ------------------------------------------

-- The stored preview of a page's subject post, for a changed subject. Not a
-- member edit: no revision, no edited_at, and no post.edited (that would send
-- the post back to screening, which subject posts skip). Server only.
create function content.refresh_subject_preview(
  page_actor uuid, subject_type text, subject_id uuid, preview jsonb
)
returns void
language sql
set search_path = ''
as $$
  update content.posts p
  set subject_preview = refresh_subject_preview.preview
  where p.author_actor_id = refresh_subject_preview.page_actor
    and p.subject_type = refresh_subject_preview.subject_type
    and p.subject_id = refresh_subject_preview.subject_id
    and p.state <> 'deleted'
$$;

revoke execute on function content.refresh_subject_preview(uuid, text, uuid, jsonb)
from public, anon, authenticated;
grant execute on function content.refresh_subject_preview(uuid, text, uuid, jsonb) to service_role;

-- Functions -------------------------------------------------------------------------------

-- Binds a source to a page, or updates the binding. Server only (sync and
-- import setup). The config must name a default content language.
create function sources.register_source(source_key text, page_actor uuid, kind text, config jsonb)
returns void
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not exists (
    select from actors.actors a where a.actor_id = register_source.page_actor and a.kind = 'page'
  ) or coalesce(register_source.config ->> 'content_language', '') not in ('en', 'fr', 'lou') then
    raise exception 'kv:invalid';
  end if;
  insert into sources.sources as s (source_key, page_actor_id, kind, config)
  values (register_source.source_key, register_source.page_actor, register_source.kind,
          register_source.config)
  on conflict (source_key) do update
  set page_actor_id = excluded.page_actor_id, kind = excluded.kind, config = excluded.config;
exception
  when check_violation or not_null_violation or unique_violation then
    raise exception 'kv:invalid';
end
$$;

-- Upserts a batch of article items for a source and publishes one post per
-- new article. Each item is an object with external_id, headline and url
-- (required) and teaser, author, published_at, image_url, section and
-- language (optional); any other key is ignored. Returns the counts.
create function sources.ingest_articles(source_key text, items jsonb)
returns table (ingested integer, updated integer, unchanged integer, skipped integer)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  src sources.sources;
  item jsonb;
  ext_id text;
  head text;
  link text;
  img text;
  sect text;
  lang text;
  pub_at timestamptz;
  art sources.articles;
  is_new boolean;
  preview jsonb;
begin
  ingested := 0;
  updated := 0;
  unchanged := 0;
  skipped := 0;
  select * into src from sources.sources s where s.source_key = ingest_articles.source_key;
  if not found then
    raise exception 'kv:not_found';
  end if;
  if jsonb_typeof(ingest_articles.items) is distinct from 'array' then
    raise exception 'kv:invalid';
  end if;

  for item in select e.value from jsonb_array_elements(ingest_articles.items) e loop
    ext_id := btrim(item ->> 'external_id');
    head := left(btrim(item ->> 'headline'), 500);
    link := btrim(item ->> 'url');
    if jsonb_typeof(item) <> 'object'
       or coalesce(length(ext_id), 0) not between 1 and 500
       or coalesce(head, '') = ''
       or coalesce(link !~ '^https?://\S+$' or length(link) > 2048, true) then
      skipped := skipped + 1;
      continue;
    end if;

    img := btrim(item ->> 'image_url');
    if img !~ '^https?://\S+$' or length(img) > 2048 then
      img := null;
    end if;
    -- A section name maps to its code; a known code passes as is.
    sect := coalesce(
      src.config -> 'sections' ->> (item ->> 'section'),
      (select e.value from jsonb_each_text(src.config -> 'sections') e
       where e.value = item ->> 'section' limit 1));
    lang := coalesce(src.config -> 'languages' ->> (item ->> 'language'),
                     src.config ->> 'content_language');
    if lang not in ('en', 'fr', 'lou') then
      lang := src.config ->> 'content_language';
    end if;

    begin
      pub_at := (item ->> 'published_at')::timestamptz;
      art := null;
      insert into sources.articles as a
        (source_key, external_id, headline, teaser, author, published_at, image_url, section, url)
      values (src.source_key, ext_id, head, left(nullif(btrim(item ->> 'teaser'), ''), 1000),
              left(nullif(btrim(item ->> 'author'), ''), 200), coalesce(pub_at, now()), img, sect,
              link)
      on conflict (source_key, external_id) do update
      set headline = excluded.headline, teaser = excluded.teaser, author = excluded.author,
          published_at = coalesce(pub_at, a.published_at), image_url = excluded.image_url,
          section = excluded.section, url = excluded.url, updated_at = now()
      where (a.headline, a.teaser, a.author, a.published_at, a.image_url, a.section, a.url)
            is distinct from (excluded.headline, excluded.teaser, excluded.author,
                              coalesce(pub_at, a.published_at), excluded.image_url,
                              excluded.section, excluded.url)
      returning a.* into art;
    exception
      when data_exception or check_violation then
        skipped := skipped + 1;
        continue;
    end;

    if art.article_id is null then
      unchanged := unchanged + 1;
      continue;
    end if;
    -- Only a new article has no post yet (or one whose post was erased).
    is_new := art.post_id is null;
    preview := jsonb_strip_nulls(jsonb_build_object(
      'headline', art.headline, 'teaser', art.teaser, 'author', art.author,
      'published_at', art.published_at, 'image_url', art.image_url, 'section', art.section,
      'url', art.url));
    if is_new then
      update sources.articles a
      set post_id = content.publish_subject_post(
        src.page_actor_id, 'article', art.article_id, preview, lang)
      where a.article_id = art.article_id;
      ingested := ingested + 1;
    else
      perform content.refresh_subject_preview(src.page_actor_id, 'article', art.article_id, preview);
      updated := updated + 1;
    end if;
  end loop;
  return next;
end
$$;

revoke execute on all functions in schema sources from public, anon, authenticated;
grant execute on all functions in schema sources to service_role;

-- The Jou Jordi source ----------------------------------------------------------------------

-- Section names are Jou Jordi's data, as its site shows them.
select sources.register_source(
  'jou_jordi',
  actors.upsert_organization('jou_jordi', 'jou_jordi', 'Jou Jòrdi', organization_type => 'media'),
  'rss',
  '{"content_language": "lou",
    "languages": {"en": "en", "fr": "fr", "lou": "lou"},
    "sections": {"Nouvèl": "news", "Komminiké": "press", "Litérati": "literature",
                 "Lamizik": "music", "Podkast": "podcast", "Résèt": "recipe"}}');

-- The source cap counts by source page ------------------------------------------------------

-- As 0028, except that an article counts toward the cap, and is capped, only
-- when its page is bound to a source.
create or replace function feed.everyone(
  before_at timestamptz, before_id uuid, n integer, cap integer
)
returns table (post_id uuid, created_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select p.post_id, p.created_at
  from content.posts_visible p
  where p.state = 'published'
    and (p.created_at, p.post_id) < (everyone.before_at, everyone.before_id)
    and (p.group_id is null or groups.is_public(p.group_id))
    -- The source cap (0: none): fewer than `cap` earlier articles by this source page that UTC day.
    and (everyone.cap = 0
         or p.subject_type is distinct from 'article'
         or not exists (select from sources.sources s where s.page_actor_id = p.author_actor_id)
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

-- api -------------------------------------------------------------------------------------

-- A page of articles, newest first (by published_at), optionally of one
-- section code (`section`; each row's code is section_code). Only articles whose post the caller may see. The last row
-- carries next_cursor when another page follows, as get_timeline's does.
create function api.list_articles(section text default null, cursor text default null)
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
    where (list_articles.section is null or a.section = list_articles.section)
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

-- The link out to the source's subscription page (US-36).
create function api.get_subscribe_url()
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
  perform identity.require_participant(auth.uid());
  return kernel.config('sources.subscribe_url') #>> '{}';
end
$$;

revoke execute on function api.list_articles(text, text), api.get_subscribe_url()
from public, anon, authenticated;
grant execute on function api.list_articles(text, text), api.get_subscribe_url()
to authenticated, service_role;

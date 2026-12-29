-- 0165 news in two languages: what the News tab reads to show a story in the member's language.
-- Neither function takes a language: each row has every one, and the app picks.
--
-- * api.list_articles adds versions, last: the same object as in the preview of the story's post
--   (sources.story_preview, 0162), and {} for an article without a feed. The other columns are
--   as they were, for builds already installed.
-- * api.list_article_sections adds names, {"<language>": "<the publisher's name>"}, and
--   position, the place of the section's first feed. Rows come in that order, those without a
--   feed last. name is as before, or the first feed's when the source's config has none. A
--   section is there only when the caller could read a story in it.
--
-- Security summary: both keep their checks, and the same roles may call them. A new column makes
-- Postgres refuse "create or replace", so both are dropped and made again, with their grants.
-- Which stories a member reads is unchanged: content.posts_visible, and none that is withdrawn.

drop function api.list_articles(text, text);
drop function api.list_article_sections();

-- As in 0162, plus versions.
create function api.list_articles(section text default null, cursor text default null)
returns table (
  article_id uuid, post_id uuid, source_key text, headline text, teaser text, author text,
  published_at timestamptz, image_url text, section_code text, url text, next_cursor text,
  versions jsonb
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
    case when more and u.ord = page_size then feed.encode_cursor(a.published_at, a.article_id) end,
    coalesce(sources.story_preview(a.article_id) -> 'versions', '{}')
  from unnest(ids) with ordinality u (article_id, ord)
  join sources.articles a on a.article_id = u.article_id
  order by u.ord;
end
$$;

-- One row per code, from the oldest source that has a story there; inactive pages left out.
create function api.list_article_sections()
returns table (section_code text, name text, names jsonb, "position" integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform identity.require_participant(auth.uid());
  return query
  with named as (
    select s.source_key, s.created_at, n.code,
      -- The config's name has no language, and comes first.
      (array_agg(n.name order by n.language is not null, n."position", n.name))[1] as name,
      coalesce(jsonb_object_agg(n.language, n.name) filter (where n.language is not null),
               '{}') as names,
      min(n."position") as "position"
    from sources.sources s
    join actors.actors a on a.actor_id = s.page_actor_id and a.status = 'active'
    cross join lateral (
      select e.value as code, e.key as name, null::text as language, null::integer as "position"
      from jsonb_each_text(
        case when jsonb_typeof(s.config -> 'sections') = 'object' then s.config -> 'sections'
             else '{}'::jsonb end) e
      union all
      select f.section_code, f.section_name, f.language, f."position"
      from sources.feeds f where f.source_key = s.source_key) n
    group by s.source_key, s.created_at, n.code
  ), live as (
    select distinct on (n.code) n.*
    from named n
    -- The newest story it can read, not "exists", which drops the order and so reads every post.
    where (
      select true from sources.articles a
      join content.posts_visible p on p.post_id = a.post_id
      where a.source_key = n.source_key and a.section = n.code and a.withdrawn_at is null
      order by a.published_at desc, a.article_id desc
      limit 1)
    order by n.code, n.created_at, n.source_key
  )
  select l.code, l.name, l.names, l."position" from live l
  order by l."position" nulls last, l.code;
end
$$;

revoke execute on function api.list_articles(text, text), api.list_article_sections()
from public, anon, authenticated;
grant execute on function api.list_articles(text, text), api.list_article_sections()
to authenticated, service_role;

-- 0045 library (K77): Nouzòt's resources, searchable by members (spec 4.13).
--
-- * A resource is catalog metadata: title, type code, description, link out
--   and image. Types are codes only (book, learning, video, music); the app
--   shows English catalog labels for them (K79). Organizations and shops are
--   not resources: they go to the directory as pages (K78).
-- * library.upsert_resource (service role) is idempotent by (source_key,
--   external_id). A changed item updates its row. Only a NEW resource upserted
--   with announce = true publishes a subject post of type 'resource' from its
--   provider's page through content.publish_subject_post, so a backfill
--   (announce = false) posts nothing, and announcing a known resource later
--   posts nothing either. An announced resource that changes refreshes its
--   post's preview (content.refresh_subject_preview, 0042).
-- * library is L6 and may not call sources (L7), so it keeps its own binding
--   of a source key to a page (library.providers). The sync (K75/K78) calls
--   library.upsert_resource directly, as spec 4.14 says.
-- * Nouzòt's own page is made by actors.upsert_organization with the page
--   source 'nouzot_page' and external id 'nouzot'. The directory import (K78)
--   will create the pages of organizations listed by Nouzòt under the page
--   source 'nouzot' with Nouzòt's own ids for them; keeping Nouzòt's page in
--   a key space of its own means no directory id can ever land on it, and the
--   import can treat everything under 'nouzot' as directory entries.
-- * 'resource' is already a subject type content.posts accepts (0019), and
--   reports on the post are reports on the post, so nothing is registered.
-- * Search folds case and accents with kernel.normalize (unaccent) on title
--   and description; trigram indexes back it. Pages are in title order
--   (normalized title, then id), 20 per page, with an opaque keyset cursor.
--
-- Until decision K74: the content language of Nouzòt's posts is a placeholder.

create schema if not exists library;
revoke all on schema library from public, anon, authenticated;
grant usage on schema library to service_role;

alter default privileges in schema library revoke execute on functions from public;
alter default privileges in schema library revoke execute on functions from anon, authenticated;

-- Tables --------------------------------------------------------------------------------

create table library.resource_types (
  code text primary key check (code ~ '^[a-z][a-z0-9_]{0,39}$'),
  sort integer not null
);
insert into library.resource_types (code, sort) values
  ('book', 1), ('learning', 2), ('video', 3), ('music', 4);

-- A source of resources and the page that announces them.
create table library.providers (
  source_key text primary key check (source_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  page_actor_id uuid not null unique references actors.actors (actor_id) on delete cascade,
  content_language text not null check (content_language in ('en', 'fr', 'lou'))
);

create table library.resources (
  resource_id uuid primary key default gen_random_uuid(),
  source_key text not null references library.providers (source_key) on delete cascade,
  external_id text not null check (length(external_id) between 1 and 500),
  title text not null
    check (length(btrim(title)) between 1 and 500 and kernel.normalize(title) is not null),
  type text not null references library.resource_types (code),
  description text check (length(description) <= 2000),
  url text not null check (url ~ '^https?://\S+$' and length(url) <= 2048),
  image_url text check (image_url ~ '^https?://\S+$' and length(image_url) <= 2048),
  post_id uuid references content.posts (post_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_key, external_id)
);
create index resources_title on library.resources (kernel.normalize(title), resource_id);
create index resources_type_title
  on library.resources (type, kernel.normalize(title), resource_id);
create index resources_title_trgm
  on library.resources using gin (kernel.normalize(title) extensions.gin_trgm_ops);
create index resources_description_trgm
  on library.resources using gin (kernel.normalize(description) extensions.gin_trgm_ops);

-- Server only: members read resources through the api functions below.
alter table library.resource_types enable row level security;
alter table library.providers enable row level security;
alter table library.resources enable row level security;
revoke all on all tables in schema library from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema library to service_role;

-- Functions -------------------------------------------------------------------------------

-- Creates or updates one resource of a provider; returns its id. Server only
-- (sync-sources). Announces it with one post from the provider's page only
-- when it is new and announce is true. Raises kv:not_found for an unknown
-- source, kv:invalid for an unknown type, an empty title or a bad link.
create function library.upsert_resource(
  external_id text,
  title text,
  type text,
  description text default null,
  url text default null,
  image_url text default null,
  announce boolean default false,
  source_key text default 'nouzot',
  lang text default null
)
returns uuid
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  prov library.providers;
  res library.resources;
  rid uuid;
  img text := nullif(btrim(upsert_resource.image_url), '');
  inserted boolean;
  preview jsonb;
begin
  select * into prov from library.providers v where v.source_key = upsert_resource.source_key;
  if not found then
    raise exception 'kv:not_found';
  end if;
  if img !~ '^https?://\S+$' or length(img) > 2048 then
    img := null;
  end if;
  -- A title of only tabs or newlines would never be listed (its sort key is null).
  if kernel.normalize(upsert_resource.title) is null then
    raise exception 'kv:invalid';
  end if;

  begin
    insert into library.resources as r
      (source_key, external_id, title, type, description, url, image_url)
    values (prov.source_key, btrim(upsert_resource.external_id), btrim(upsert_resource.title),
            upsert_resource.type, left(nullif(btrim(upsert_resource.description), ''), 2000),
            btrim(upsert_resource.url), img)
    on conflict (source_key, external_id) do update
    set title = excluded.title, type = excluded.type, description = excluded.description,
        url = excluded.url, image_url = excluded.image_url, updated_at = now()
    where (r.title, r.type, r.description, r.url, r.image_url)
          is distinct from (excluded.title, excluded.type, excluded.description, excluded.url,
                            excluded.image_url)
    returning r.resource_id, (r.xmax = 0) into rid, inserted;
  exception
    when check_violation or not_null_violation or foreign_key_violation then
      raise exception 'kv:invalid';
  end;

  if rid is null then
    -- Unchanged.
    return (select r.resource_id from library.resources r
            where r.source_key = prov.source_key
              and r.external_id = btrim(upsert_resource.external_id));
  end if;
  select * into res from library.resources r where r.resource_id = rid;

  preview := jsonb_strip_nulls(jsonb_build_object(
    'title', res.title, 'type', res.type, 'description', res.description, 'url', res.url,
    'image_url', res.image_url));
  if inserted and upsert_resource.announce then
    update library.resources r
    set post_id = content.publish_subject_post(
      prov.page_actor_id, 'resource', res.resource_id, preview,
      coalesce(upsert_resource.lang, prov.content_language))
    where r.resource_id = res.resource_id;
  elsif not inserted and res.post_id is not null then
    perform content.refresh_subject_preview(prov.page_actor_id, 'resource', res.resource_id,
                                            preview);
  end if;
  return res.resource_id;
end
$$;

-- An opaque page cursor for (normalized title, id); base64url text.
create function library.encode_cursor(title_key text, id uuid)
returns text
language sql
immutable
set search_path = ''
as $$
  select translate(encode(convert_to(
    jsonb_build_object('t', encode_cursor.title_key, 'i', encode_cursor.id)::text, 'UTF8'),
    'base64'), E'+/=\n', '-_')
$$;

-- The (normalized title, id) a cursor stands for; kv:invalid when it is not one.
create function library.decode_cursor(cursor text, out title_key text, out id uuid)
language plpgsql
immutable
set search_path = ''
as $$
declare
  b64 text;
  doc jsonb;
begin
  if decode_cursor.cursor !~ '^[A-Za-z0-9_-]+$' or length(decode_cursor.cursor) > 3000 then
    raise exception 'kv:invalid';
  end if;
  b64 := translate(decode_cursor.cursor, '-_', '+/');
  b64 := b64 || repeat('=', (4 - length(b64) % 4) % 4);
  doc := convert_from(decode(b64, 'base64'), 'UTF8')::jsonb;
  title_key := doc ->> 't';
  id := (doc ->> 'i')::uuid;
  if title_key is null or id is null then
    raise exception 'kv:invalid';
  end if;
exception
  when others then
    raise exception 'kv:invalid';
end
$$;

-- One page of resources in title order, of one type or all, matching a
-- search or not. Only post ids the viewer may see are handed out. The last
-- row carries next_cursor when another page follows. Server only.
create function library.search(type text, search text, cursor text)
returns table (
  resource_id uuid, type_code text, title text, description text, url text, image_url text,
  post_id uuid, next_cursor text
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  page_size constant integer := 20;
  term text := kernel.normalize(search.search);
  pattern text := '%' || replace(replace(replace(term, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  after_title text := '';
  after_id uuid := '00000000-0000-0000-0000-000000000000';
  ids uuid[];
  more boolean;
begin
  if search.type is not null
     and not exists (select from library.resource_types t where t.code = search.type) then
    raise exception 'kv:invalid';
  end if;
  if search.cursor is not null then
    select c.title_key, c.id into after_title, after_id from library.decode_cursor(search.cursor) c;
  end if;

  ids := array(
    select r.resource_id
    from library.resources r
    where (search.type is null or r.type = search.type)
      and (term is null
           or kernel.normalize(r.title) like pattern
           or kernel.normalize(r.description) like pattern)
      and (kernel.normalize(r.title), r.resource_id) > (after_title, after_id)
    order by kernel.normalize(r.title), r.resource_id
    limit page_size + 1);
  more := cardinality(ids) > page_size;
  ids := ids[1:page_size];

  return query
  select r.resource_id, r.type, r.title, r.description, r.url, r.image_url, p.post_id,
    case when more and u.ord = page_size
      then library.encode_cursor(kernel.normalize(r.title), r.resource_id) end
  from unnest(ids) with ordinality u (resource_id, ord)
  join library.resources r on r.resource_id = u.resource_id
  left join content.posts_visible p on p.post_id = r.post_id
  order by u.ord;
end
$$;

revoke execute on all functions in schema library from public, anon, authenticated;
grant execute on all functions in schema library to service_role;

-- The Nouzòt provider ---------------------------------------------------------------------

insert into library.providers (source_key, page_actor_id, content_language)
values ('nouzot',
        actors.upsert_organization('nouzot_page', 'nouzot', 'Nouzòt',
                                   organization_type => 'language'),
        'lou');

-- api -------------------------------------------------------------------------------------

-- A page of resources in title order: of one type code (`type`) or all, and
-- matching `search` in the title or description, ignoring case and accents,
-- or not. Pass the last row's next_cursor for the next page. kv:invalid for
-- an unknown type or a bad cursor.
create function api.search_resources(
  type text default null, search text default null, cursor text default null
)
returns table (
  resource_id uuid, type_code text, title text, description text, url text, image_url text,
  post_id uuid, next_cursor text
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
  return query
  select * from library.search(search_resources.type, search_resources.search,
                               search_resources.cursor);
end
$$;

-- The learning resources (US-44), in title order, a page at a time.
create function api.list_learning_resources(cursor text default null)
returns table (
  resource_id uuid, type_code text, title text, description text, url text, image_url text,
  post_id uuid, next_cursor text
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
  return query select * from library.search('learning', null, list_learning_resources.cursor);
end
$$;

-- One resource; kv:not_found when there is none.
create function api.get_resource(resource uuid)
returns table (
  resource_id uuid, type_code text, title text, description text, url text, image_url text,
  post_id uuid
)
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
  select r.resource_id, r.type, r.title, r.description, r.url, r.image_url, p.post_id
  from library.resources r
  left join content.posts_visible p on p.post_id = r.post_id
  where r.resource_id = get_resource.resource;
  if not found then
    raise exception 'kv:not_found';
  end if;
end
$$;

revoke execute on function api.search_resources(text, text, text),
  api.list_learning_resources(text), api.get_resource(uuid)
from public, anon, authenticated;
grant execute on function api.search_resources(text, text, text),
  api.list_learning_resources(text), api.get_resource(uuid)
to authenticated, service_role;

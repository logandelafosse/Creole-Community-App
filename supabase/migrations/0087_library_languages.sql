-- 0087 The language a library resource teaches or is about.
--
-- * The library covers Kouri-Vini, Louisiana French and Louisiana Spanish
--   (product owner, 2026-12-24), so a resource carries the codes of the
--   Louisiana languages it teaches, is in or is about: none, one or several
--   (a bilingual anthology is in two). They are the library's own codes, not
--   content.posts' interface languages: 'fr' and 'es' there mean French and
--   Spanish at large. The app shows English catalog labels for them.
-- * library.upsert_resource takes them (null means none) and refuses an unknown
--   code; an export row carries them as `languages`, a list of codes.
-- * api.search_resources and api.list_learning_resources filter by one language,
--   and every read returns a resource's languages. Their results gain a column,
--   so the functions are dropped and made again, with the grants they had.
-- * Chinbo's page (seeded by 0061) gets the site Nouzòt lists for it. The import
--   file leaves Chinbo out, so that it doesn't get a second page.

create table library.languages (
  code text primary key check (code ~ '^[a-z][a-z0-9_]{0,39}$'),
  sort integer not null
);
insert into library.languages (code, sort) values
  ('kouri_vini', 1), ('louisiana_french', 2), ('louisiana_spanish', 3);
alter table library.languages enable row level security;
revoke all on library.languages from public, anon, authenticated;
grant select, insert, update, delete on library.languages to service_role;

alter table library.resources add column languages text[] not null default '{}'
  check (array_position(languages, null) is null and cardinality(languages) <= 10);

-- The codes, each once and in the table's order; kv:invalid for an unknown one.
create function library.clean_languages(codes text[])
returns text[]
language plpgsql
stable
set search_path = ''
as $$
begin
  if exists (select from unnest(clean_languages.codes) c (code)
             where not exists (select from library.languages l where l.code = c.code)) then
    raise exception 'kv:invalid';
  end if;
  return array(select l.code from library.languages l
               where l.code = any (clean_languages.codes) order by l.sort);
end
$$;

-- Library functions ------------------------------------------------------------------------

drop function api.search_resources(text, text, text);
drop function api.list_learning_resources(text);
drop function api.get_resource(uuid);
drop function library.search(text, text, text);
drop function library.upsert_resource(text, text, text, text, text, text, boolean, text, text);

-- As 0045, with the languages the resource teaches or is about (null: none).
create function library.upsert_resource(
  external_id text,
  title text,
  type text,
  description text default null,
  url text default null,
  image_url text default null,
  announce boolean default false,
  source_key text default 'nouzot',
  lang text default null,
  languages text[] default null
)
returns uuid
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  langs text[] := library.clean_languages(upsert_resource.languages);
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
      (source_key, external_id, title, type, description, url, image_url, languages)
    values (prov.source_key, btrim(upsert_resource.external_id), btrim(upsert_resource.title),
            upsert_resource.type, left(nullif(btrim(upsert_resource.description), ''), 2000),
            btrim(upsert_resource.url), img, langs)
    on conflict (source_key, external_id) do update
    set title = excluded.title, type = excluded.type, description = excluded.description,
        url = excluded.url, image_url = excluded.image_url,
        languages = excluded.languages, updated_at = now()
    where (r.title, r.type, r.description, r.url, r.image_url, r.languages)
          is distinct from (excluded.title, excluded.type, excluded.description, excluded.url,
                            excluded.image_url, excluded.languages)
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

-- As 0045, of one language or all.
create function library.search(type text, search text, cursor text, language text)
returns table (
  resource_id uuid, type_code text, title text, description text, url text, image_url text,
  post_id uuid, next_cursor text, languages text[]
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
  if search.language is not null
     and not exists (select from library.languages l where l.code = search.language) then
    raise exception 'kv:invalid';
  end if;
  if search.cursor is not null then
    select c.title_key, c.id into after_title, after_id from library.decode_cursor(search.cursor) c;
  end if;

  ids := array(
    select r.resource_id
    from library.resources r
    where (search.type is null or r.type = search.type)
      and (search.language is null or search.language = any (r.languages))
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
      then library.encode_cursor(kernel.normalize(r.title), r.resource_id) end,
    r.languages
  from unnest(ids) with ordinality u (resource_id, ord)
  join library.resources r on r.resource_id = u.resource_id
  left join content.posts_visible p on p.post_id = r.post_id
  order by u.ord;
end
$$;

revoke execute on function
  library.clean_languages(text[]),
  library.upsert_resource(text, text, text, text, text, text, boolean, text, text, text[]),
  library.search(text, text, text, text)
from public, anon, authenticated;
grant execute on function
  library.clean_languages(text[]),
  library.upsert_resource(text, text, text, text, text, text, boolean, text, text, text[]),
  library.search(text, text, text, text)
to service_role;

-- The import --------------------------------------------------------------------------------

-- An export row's `languages`: a list of codes; none when absent. kv:invalid
-- when it is not a list of strings.
create function sources.row_languages(r jsonb)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  codes jsonb := coalesce(r -> 'languages', '[]');
begin
  if jsonb_typeof(codes) <> 'array' then
    raise exception 'kv:invalid';
  end if;
  if exists (select from jsonb_array_elements(codes) c (code)
             where jsonb_typeof(c.code) <> 'string') then
    raise exception 'kv:invalid';
  end if;
  return array(select btrim(c.code) from jsonb_array_elements_text(codes) c (code));
end
$$;
revoke execute on function sources.row_languages(jsonb) from public, anon, authenticated;
grant execute on function sources.row_languages(jsonb) to service_role;

-- As 0048, reading each resource's `languages`.
create or replace function sources.record_import(source_key text, export jsonb, error text)
returns table (resources integer, organizations integer, announced boolean, failed jsonb)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  announce boolean;
  res_ids text[] := '{}';
  org_ids text[] := '{}';
  r jsonb;
  i bigint;
  ext text;
  contact jsonb;
  links text[];
begin
  if not exists (select from sources.sources s
                 where s.source_key = record_import.source_key and s.kind = 'import') then
    raise exception 'kv:not_found';
  end if;
  insert into sources.sync_state (source_key) values (record_import.source_key)
  on conflict (source_key) do nothing;
  if record_import.error is not null then
    update sources.sync_state st
    set last_run_at = now(), last_error = left(record_import.error, 2000)
    where st.source_key = record_import.source_key;
    return;
  end if;
  if jsonb_typeof(record_import.export -> 'resources') is distinct from 'array'
     or jsonb_typeof(record_import.export -> 'organizations') is distinct from 'array' then
    raise exception 'kv:invalid';
  end if;

  -- Only a person turns announcing on (config "announce": true), after the backfill.
  select coalesce(s.config -> 'announce' = 'true'::jsonb, false) into announce
  from sources.sources s where s.source_key = record_import.source_key;
  announced := announce; failed := '[]';

  for r, i in select e.value, e.ord - 1
              from jsonb_array_elements(record_import.export -> 'resources')
                   with ordinality e (value, ord) loop
    ext := sources.import_row_text(r, 'external_id');
    begin
      if ext is null or length(ext) > 500 then
        raise exception 'kv:invalid';
      end if;
      perform library.upsert_resource(
        ext, sources.import_row_text(r, 'title'), sources.import_row_text(r, 'type'),
        description => sources.import_row_text(r, 'description'),
        url => sources.import_row_text(r, 'url'),
        image_url => sources.import_row_text(r, 'image_url'), announce => announce,
        source_key => record_import.source_key, languages => sources.row_languages(r));
      res_ids := res_ids || ext;
    exception
      when raise_exception or data_exception or integrity_constraint_violation then
        failed := failed || jsonb_build_object('list', 'resources', 'index', i,
          'external_id', left(ext, 500), 'reason', sources.import_reason(sqlerrm));
    end;
  end loop;

  for r, i in select e.value, e.ord - 1
              from jsonb_array_elements(record_import.export -> 'organizations')
                   with ordinality e (value, ord) loop
    ext := sources.import_row_text(r, 'external_id');
    contact := sources.row_contact(r);
    links := case when jsonb_typeof(coalesce(r -> 'links', '[]')) = 'array'
      then array(select case when jsonb_typeof(l) = 'string' then nullif(btrim(l #>> '{}'), '') end
                 from jsonb_array_elements(coalesce(r -> 'links', '[]')) l) end;
    begin
      if ext is null or length(ext) > 500 or contact is null or links is null
         or cardinality(links) > 10
         or exists (select from unnest(links) l where l is null or l !~ '^https?://\S+$'
                    or length(l) > 2048)
         or length(sources.import_row_text(r, 'description')) > 2000 then
        raise exception 'kv:invalid';
      end if;
      perform actors.upsert_organization(
        record_import.source_key, ext, sources.import_row_text(r, 'name'),
        description => sources.import_row_text(r, 'description'),
        organization_type => sources.import_row_text(r, 'type'), contact => contact,
        links => links);
      org_ids := org_ids || ext;
    exception
      when raise_exception or data_exception or integrity_constraint_violation then
        failed := failed || jsonb_build_object('list', 'organizations', 'index', i,
          'external_id', left(ext, 500), 'reason', sources.import_reason(sqlerrm));
    end;
  end loop;

  -- A row listed twice in one export is one row.
  resources := (select count(distinct x) from unnest(res_ids) x);
  organizations := (select count(distinct x) from unnest(org_ids) x);
  update sources.sync_state st
  set last_run_at = now(), last_ok_at = now(), last_error = null
  where st.source_key = record_import.source_key;
  return next;
end
$$;

-- api -----------------------------------------------------------------------------------------

-- A page of resources in title order: of one type code (`type`) or all, of one
-- language code (`language`) or all, and matching `search` in the title or
-- description, ignoring case and accents, or not. Pass the last row's
-- next_cursor for the next page. kv:invalid for an unknown type or language or
-- a bad cursor.
create function api.search_resources(
  type text default null, search text default null, cursor text default null,
  language text default null
)
returns table (
  resource_id uuid, type_code text, title text, description text, url text, image_url text,
  post_id uuid, next_cursor text, languages text[]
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
                               search_resources.cursor, search_resources.language);
end
$$;

-- The learning resources (US-44) of one language or all, in title order, a page at a time.
create function api.list_learning_resources(
  cursor text default null, language text default null
)
returns table (
  resource_id uuid, type_code text, title text, description text, url text, image_url text,
  post_id uuid, next_cursor text, languages text[]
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
  select * from library.search('learning', null, list_learning_resources.cursor,
                               list_learning_resources.language);
end
$$;

-- One resource; kv:not_found when there is none.
create function api.get_resource(resource uuid)
returns table (
  resource_id uuid, type_code text, title text, description text, url text, image_url text,
  post_id uuid, languages text[]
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
  select r.resource_id, r.type, r.title, r.description, r.url, r.image_url, p.post_id,
    r.languages
  from library.resources r
  left join content.posts_visible p on p.post_id = r.post_id
  where r.resource_id = get_resource.resource;
  if not found then
    raise exception 'kv:not_found';
  end if;
end
$$;

revoke execute on function api.search_resources(text, text, text, text),
  api.list_learning_resources(text, text), api.get_resource(uuid)
from public, anon, authenticated;
grant execute on function api.search_resources(text, text, text, text),
  api.list_learning_resources(text, text), api.get_resource(uuid)
to authenticated, service_role;

-- Chinbo's page -------------------------------------------------------------------------------

update actors.pages
set contact = contact || '{"website": "http://www.chinbo.org/kv/"}', updated_at = now()
where source = 'seed' and external_id = 'chinbo' and not claimed and contact ->> 'website' is null;

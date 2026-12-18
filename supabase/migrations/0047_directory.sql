-- 0047 directory (K80): members find organizations, and managers keep their
-- pages correct (spec 4.4).
--
-- * The directory is every active page that has an organization type, by
--   name, filtered by type and searched by name without case or accents
--   (kernel.normalize). Pages hidden by moderation, and pages hidden from the
--   caller by a block or mute, are left out. Paging is by an opaque cursor that
--   holds the last row's normalized name and id, carried as next_cursor on a
--   full page's last row, so a rename between pages repeats or skips nothing.
-- * Only a manager of an active page edits it. Every edit passes
--   moderation.admit('page') with every text it sets (name, description,
--   contact, links, hours), and emits
--   page.updated with the page's id only. Pages are actors, so the 'profile'
--   subject type already covers reports; nothing new is registered.

-- Search by name, and browse in list_organizations' order.
create index pages_name_search
  on actors.pages using gin (kernel.normalize(name) extensions.gin_trgm_ops);
create index pages_directory
  on actors.pages (kernel.normalize(name), actor_id) where organization_type is not null;

-- Module functions -------------------------------------------------------------------

-- An opaque page cursor for (normalized name, id); base64url text.
create function actors.encode_cursor(name_key text, id uuid)
returns text
language sql
immutable
set search_path = ''
as $$
  select translate(encode(convert_to(
    jsonb_build_object('n', encode_cursor.name_key, 'i', encode_cursor.id)::text, 'UTF8'),
    'base64'), E'+/=\n', '-_')
$$;

-- The (normalized name, id) a cursor stands for; kv:invalid when it is not one.
create function actors.decode_cursor(cursor text, out name_key text, out id uuid)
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
  name_key := doc ->> 'n';
  id := (doc ->> 'i')::uuid;
  if name_key is null or id is null then
    raise exception 'kv:invalid';
  end if;
exception
  when others then
    raise exception 'kv:invalid';
end
$$;

-- Pages in the directory: active, typed, not hidden. `type` filters by
-- organization type, `search` matches the name, `cursor` is the next_cursor of
-- the last row already shown.
create function actors.list_organizations(
  account uuid,
  type text default null,
  search text default null,
  cursor text default null
)
returns table (
  actor_id uuid, name text, description text, organization_type text, claimed boolean,
  following boolean, next_cursor text
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  page_size constant integer := 30;
  me uuid;
  term text := kernel.normalize(list_organizations.search);
  pattern text := '%' || replace(replace(replace(term, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  after_name text;
  after_id uuid;
  ids uuid[];
  more boolean;
begin
  perform identity.require_participant(list_organizations.account);
  me := actors.actor_of(list_organizations.account);
  if list_organizations.type is not null and not exists (
    select from actors.organization_types t where t.code = list_organizations.type
  ) then
    raise exception 'kv:invalid';
  end if;
  if list_organizations.cursor is not null then
    select c.name_key, c.id into after_name, after_id
    from actors.decode_cursor(list_organizations.cursor) c;
  end if;

  ids := array(
    select p.actor_id
    from actors.pages p
    join actors.actors a on a.actor_id = p.actor_id
    where a.status = 'active'
      and p.organization_type is not null
      and (list_organizations.type is null or p.organization_type = list_organizations.type)
      and (term is null or kernel.normalize(p.name) like pattern)
      and (after_id is null or (kernel.normalize(p.name), p.actor_id) > (after_name, after_id))
      and not moderation.is_hidden('profile', p.actor_id)
      and not graph.hidden_between(me, p.actor_id)
    order by kernel.normalize(p.name), p.actor_id
    limit page_size + 1);
  more := cardinality(ids) > page_size;
  ids := ids[1:page_size];

  return query
  select p.actor_id, p.name, p.description, p.organization_type, p.claimed,
         graph.follows(me, p.actor_id),
         case when more and u.ord = page_size
           then actors.encode_cursor(kernel.normalize(p.name), p.actor_id) end
  from unnest(ids) with ordinality u (actor_id, ord)
  join actors.pages p on p.actor_id = u.actor_id
  order by u.ord;
end
$$;

-- Changes a page the caller manages. `patch` holds only the fields to change:
-- name, description, organization_type, contact {email, phone, website,
-- address}, links (http or https, at most ten), hours {mon..sun: text}. A null
-- or empty value clears a field, except the name, which can change but not go
-- blank. Blank contact and hours entries are left out.
create function actors.update_page(account uuid, page uuid, patch jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'name', 'description', 'organization_type', 'contact', 'links', 'hours'];
  contact_keys constant text[] := array['email', 'phone', 'website', 'address'];
  days constant text[] := array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  url constant text := '^https?://[^\s]+$';
  new_contact jsonb;
  new_links text[];
  new_hours jsonb;
begin
  perform identity.require_participant(update_page.account);
  perform moderation.require(moderation.admit('page', concat_ws(' ',
    patch ->> 'name', patch ->> 'description',
    (select string_agg(v #>> '{}', ' ')
     from (select jsonb_path_query(patch, 'lax $.contact.*')
           union all select jsonb_path_query(patch, 'lax $.links[*]')
           union all select jsonb_path_query(patch, 'lax $.hours.*')) t (v)))));

  if not exists (
    select from actors.actors a where a.actor_id = update_page.page and a.kind = 'page'
  ) then
    raise exception 'kv:not_found';
  end if;
  if not actors.can_act_as(update_page.account, update_page.page) then
    raise exception 'kv:forbidden';
  end if;

  if patch is null or jsonb_typeof(patch) <> 'object'
     or exists (select from jsonb_object_keys(patch) k where k <> all (allowed))
     or (patch ? 'name' and (jsonb_typeof(patch -> 'name') <> 'string'
                             or btrim(patch ->> 'name') = ''))
     or (patch ? 'description' and jsonb_typeof(patch -> 'description') not in ('string', 'null'))
     or (patch ? 'organization_type'
         and jsonb_typeof(patch -> 'organization_type') not in ('string', 'null'))
     or (patch ? 'contact' and jsonb_typeof(patch -> 'contact') not in ('object', 'null'))
     or (patch ? 'links' and jsonb_typeof(patch -> 'links') not in ('array', 'null'))
     or (patch ? 'hours' and jsonb_typeof(patch -> 'hours') not in ('object', 'null')) then
    raise exception 'kv:invalid';
  end if;

  if jsonb_typeof(patch -> 'contact') = 'object' then
    if exists (
      select from jsonb_each(patch -> 'contact') e
      where e.key <> all (contact_keys) or jsonb_typeof(e.value) <> 'string'
         or length(e.value #>> '{}') > 200
    ) then
      raise exception 'kv:invalid';
    end if;
    select coalesce(jsonb_object_agg(e.key, btrim(e.value)), '{}') into new_contact
    from jsonb_each_text(patch -> 'contact') e
    where btrim(e.value) <> '';
    if (new_contact ? 'email' and new_contact ->> 'email' !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
       or (new_contact ? 'website' and new_contact ->> 'website' !~ url) then
      raise exception 'kv:invalid';
    end if;
  end if;

  if jsonb_typeof(patch -> 'links') = 'array' then
    if jsonb_array_length(patch -> 'links') > 10 or exists (
      select from jsonb_array_elements(patch -> 'links') l
      where jsonb_typeof(l) <> 'string' or btrim(l #>> '{}') !~ url
         or length(l #>> '{}') > 500
    ) then
      raise exception 'kv:invalid';
    end if;
    new_links := array(select btrim(l) from jsonb_array_elements_text(patch -> 'links') l);
  end if;

  if jsonb_typeof(patch -> 'hours') = 'object' then
    if exists (
      select from jsonb_each(patch -> 'hours') e
      where e.key <> all (days) or jsonb_typeof(e.value) <> 'string'
         or length(e.value #>> '{}') > 60
    ) then
      raise exception 'kv:invalid';
    end if;
    select jsonb_object_agg(e.key, btrim(e.value)) into new_hours
    from jsonb_each_text(patch -> 'hours') e
    where btrim(e.value) <> '';
  end if;

  update actors.pages p set
    name = case when patch ? 'name' then btrim(patch ->> 'name') else p.name end,
    description = case when patch ? 'description'
      then nullif(btrim(patch ->> 'description'), '') else p.description end,
    organization_type = case when patch ? 'organization_type'
      then patch ->> 'organization_type' else p.organization_type end,
    contact = case when patch ? 'contact' then coalesce(new_contact, '{}') else p.contact end,
    links = case when patch ? 'links' then coalesce(new_links, '{}') else p.links end,
    hours = case when patch ? 'hours' then new_hours else p.hours end,
    updated_at = now()
  where p.actor_id = update_page.page;

  perform kernel.emit('page.updated', jsonb_build_object('actor_id', update_page.page));
exception
  when check_violation or foreign_key_violation then
    raise exception 'kv:invalid';
end
$$;

revoke execute on function
  actors.list_organizations(uuid, text, text, text), actors.update_page(uuid, uuid, jsonb),
  actors.encode_cursor(text, uuid), actors.decode_cursor(text)
from public, anon, authenticated;
grant execute on function
  actors.list_organizations(uuid, text, text, text), actors.update_page(uuid, uuid, jsonb)
to service_role;

-- api ---------------------------------------------------------------------------------

insert into kernel.write_rpcs (object) values
  ('api.update_page(uuid,jsonb)'),
  ('actors.update_page(uuid,uuid,jsonb)')
on conflict do nothing;

create function api.list_organizations(
  type text default null, search text default null, cursor text default null
)
returns table (
  actor_id uuid, name text, description text, organization_type text, claimed boolean,
  following boolean, next_cursor text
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
  return query select * from actors.list_organizations(
    auth.uid(), list_organizations.type, list_organizations.search, list_organizations.cursor);
end
$$;

create function api.update_page(page uuid, patch jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform actors.update_page(auth.uid(), update_page.page, update_page.patch);
end
$$;

-- The organization types a page may have, in the order a screen lists them.
create view api.organization_types with (security_invoker = true) as
select t.code, t.sort from actors.organization_types t;

revoke execute on function
  api.list_organizations(text, text, text), api.update_page(uuid, jsonb)
from public, anon, authenticated;
grant execute on function
  api.list_organizations(text, text, text), api.update_page(uuid, jsonb)
to authenticated, service_role;
revoke all on api.organization_types from public, anon, authenticated;
grant select on api.organization_types to authenticated, service_role;

-- 0048 Nouzòt import (K78): a repeatable import of Nouzòt's export (decision K74).
--
-- * 'nouzot' is registered as an `import` source bound to Nouzòt's own page
--   (made by 0045 under the page source 'nouzot_page'). Its config names the
--   export (`export_url`, a placeholder until K74 is confirmed [verify]).
-- * sync-sources fetches the export and calls api.import_source once, with
--   the export's rows or the error code. sources.record_import reads each
--   resource into library.upsert_resource (source key 'nouzot') and each
--   organization or shop into actors.upsert_organization (page source
--   'nouzot', Nouzòt's own ids), so they become unclaimed directory pages.
-- * Announcing is a switch in the source's config, `announce`, off by default
--   (K74: announce off for the backfill). While it is off a run posts nothing.
--   A person turns it on after checking the backfill; from then on a run
--   announces only resources new to the library. It is never decided from the
--   run history, so a failed, empty or refused run can't turn it on.
--   Re-running updates rows by external id and adds no duplicates.
-- * A row that fails validation is skipped and returned with its list, index
--   and external id (never its text); the rest of the run goes on.
-- * The import runs on demand: sources.start_import(source_key) posts the
--   request to sync-sources with the same Vault secrets as the sync tick. It
--   has no schedule until K74's cadence is decided [verify].

insert into kernel.config (key, value) values ('sources.import_max_bytes', '10000000')
on conflict (key) do nothing;

select sources.register_source(
  'nouzot',
  (select p.actor_id from actors.pages p
   where p.source = 'nouzot_page' and p.external_id = 'nouzot'),
  'import',
  '{"content_language": "lou", "export_url": "https://example.com/nouzot/export.json",
    "announce": false}');

insert into sources.sync_state (source_key) values ('nouzot')
on conflict (source_key) do nothing;

-- A string value of an export row, trimmed; null when absent, empty or not a string.
create function sources.import_row_text(r jsonb, key text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(r ->> key), '') where jsonb_typeof(r -> key) = 'string'
$$;

-- A failed row's reason: the kv code it raised ('invalid', 'not_found'), else 'invalid'.
create function sources.import_reason(message text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(substring(message from '^kv:([a-z][a-z0-9_]*)$'), 'invalid')
$$;

-- The contact object of an organization row, or null when it breaks the shape:
-- only email, phone, website and address, each a string of at most 300
-- characters, and the website an http(s) link.
create function sources.row_contact(r jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  c jsonb := coalesce(r -> 'contact', '{}');
begin
  if jsonb_typeof(c) <> 'object'
     or exists (select from jsonb_each(c) e
                where e.key not in ('email', 'phone', 'website', 'address')
                   or jsonb_typeof(e.value) <> 'string' or length(e.value #>> '{}') > 300)
     or coalesce(c ->> 'website', 'https://x') !~ '^https?://\S+$' then
    return null;
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'email', sources.import_row_text(c, 'email'),
    'phone', sources.import_row_text(c, 'phone'),
    'website', sources.import_row_text(c, 'website'),
    'address', sources.import_row_text(c, 'address')));
end
$$;

-- Imports an export, or records a failed fetch by its code ('fetch:timeout').
-- export is {"resources": [...], "organizations": [...]}; see functions.md for
-- the row keys. Returns how many distinct rows (by external id) went in,
-- whether new resources were announced (the config's `announce`), and the rows
-- that failed: [{list, index, external_id, reason}].
-- kv:not_found for an unknown or non-import source; kv:invalid for a bad export.
create function sources.record_import(source_key text, export jsonb, error text)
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
        source_key => record_import.source_key);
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

-- What start_import posts to sync-sources for one import source.
create function sources.import_request(source_key text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('source_key', s.source_key, 'export_url', s.config ->> 'export_url',
    'timeout_ms', kernel.config_int('sources.fetch_timeout_ms', 15000),
    'max_bytes', kernel.config_int('sources.import_max_bytes', 10000000))
  from sources.sources s
  where s.source_key = import_request.source_key and s.kind = 'import'
    and coalesce(s.config ->> 'export_url', '') ~ '^https://\S+$'
$$;

-- Starts one run of an import (server only, e.g. from the SQL editor). Null
-- until the Vault secrets and pg_net exist; kv:not_found for a source with no
-- export URL.
create function sources.start_import(source_key text)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  request jsonb := sources.import_request(start_import.source_key);
  base_url text;
  secret text;
begin
  if request is null then
    raise exception 'kv:not_found';
  end if;
  if to_regclass('vault.decrypted_secrets') is null or not exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'net' and p.proname = 'http_post'
  ) then
    return null;
  end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into base_url using 'kv_functions_url';
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into secret using 'kv_cron_secret';
  if base_url is null or secret is null then
    return null;
  end if;
  perform net.http_post(
    url := rtrim(base_url, '/') || '/sync-sources',
    body := request,
    headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
    timeout_milliseconds := 120000
  );
  return true;
end
$$;

revoke execute on function
  sources.import_row_text(jsonb, text), sources.row_contact(jsonb), sources.import_reason(text),
  sources.record_import(text, jsonb, text), sources.import_request(text),
  sources.start_import(text)
from public, anon, authenticated;
grant execute on function
  sources.import_row_text(jsonb, text), sources.row_contact(jsonb), sources.import_reason(text),
  sources.record_import(text, jsonb, text), sources.import_request(text),
  sources.start_import(text)
to service_role;

-- api: server only, for sync-sources ---------------------------------------------------

create function api.import_source(source_key text, export jsonb, error text default null)
returns table (resources integer, organizations integer, announced boolean, failed jsonb)
language sql
set search_path = ''
as $$
  select * from sources.record_import(import_source.source_key, import_source.export,
                                      import_source.error)
$$;

revoke execute on function api.import_source(text, jsonb, text) from public, anon, authenticated;
grant execute on function api.import_source(text, jsonb, text) to service_role;

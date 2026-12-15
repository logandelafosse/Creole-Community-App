-- 0011 media (K35): one home for photos, so the privacy rule has one home.
--
-- The app resizes each photo and removes its metadata (location included)
-- before upload, then registers it here. Files live in Storage:
--   media  (public read): <account>/<media id>/{thumb,feed,full}.jpg
--   claims (private):     <account>/<media id>/full.jpg, for page-claim proof
-- A member writes only under their own account folder. Media that nothing
-- refers to after a grace period is removed by the media-cleanup function.

create schema if not exists media;
revoke all on schema media from public, anon;
grant usage on schema media to authenticated, service_role;

alter default privileges in schema media revoke execute on functions from public;
alter default privileges in schema media revoke execute on functions from anon, authenticated;

insert into kernel.config (key, value) values
  -- Hours an upload may stay unreferenced before cleanup removes it.
  ('media.orphan_grace_hours', '24'),
  ('media.max_bytes', '10485760')
on conflict (key) do nothing;

-- Tables -------------------------------------------------------------------

create table media.media (
  media_id uuid primary key,
  owner_account_id uuid not null references identity.accounts (account_id) on delete cascade,
  purpose text not null check (purpose in ('avatar', 'post', 'group', 'claim')),
  bucket text not null check (bucket in ('media', 'claims')),
  -- Folder of the files: <owner>/<media id>.
  path text not null unique,
  width integer not null check (width between 1 and 10000),
  height integer not null check (height between 1 and 10000),
  bytes integer not null check (bytes > 0),
  created_at timestamptz not null default now(),
  check (path = owner_account_id::text || '/' || media_id::text),
  check ((bucket = 'claims') = (purpose = 'claim'))
);
create index media_owner on media.media (owner_account_id);
create index media_created on media.media (created_at);

-- Columns that refer to media. A module that stores media ids adds its column
-- here, so cleanup never removes a photo still in use.
create table media.referrers (
  table_schema name not null,
  table_name name not null,
  column_name name not null,
  primary key (table_schema, table_name, column_name)
);
insert into media.referrers values ('actors', 'member_profiles', 'avatar_media_id');

alter table media.media enable row level security;
alter table media.referrers enable row level security;

-- Members read photo details; claim proof only its owner and moderators.
create policy media_visible on media.media
  for select to authenticated
  using (
    (select identity.can_participate((select auth.uid())))
    and (
      purpose <> 'claim'
      or owner_account_id = (select auth.uid())
      or (select identity.has_role((select auth.uid()), 'moderator'))
      or (select identity.has_role((select auth.uid()), 'admin'))
    )
  );

revoke all on all tables in schema media from public, anon, authenticated;
grant select on media.media to authenticated;
grant select, insert, update, delete on all tables in schema media to service_role;

-- Storage buckets and policies ----------------------------------------------------
-- Storage exists on Supabase (hosted, local stack, CI image); a plain Postgres
-- used for quick local tests skips this part.

do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    return;
  end if;

  -- Older storage schemas (the bare database image) lack the limit columns.
  if exists (
    select from information_schema.columns
    where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types'
  ) then
    execute $b$
      insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('media', 'media', true, 10485760, array['image/jpeg']),
             ('claims', 'claims', false, 10485760, array['image/jpeg'])
      on conflict (id) do nothing
    $b$;
  elsif exists (
    select from information_schema.columns
    where table_schema = 'storage' and table_name = 'buckets' and column_name = 'public'
  ) then
    execute $b$
      insert into storage.buckets (id, name, public)
      values ('media', 'media', true), ('claims', 'claims', false)
      on conflict (id) do nothing
    $b$;
  else
    execute $b$
      insert into storage.buckets (id, name) values ('media', 'media'), ('claims', 'claims')
      on conflict (id) do nothing
    $b$;
  end if;

  -- Uploads: members who may take part, into their own folder only.
  execute $p$
    create policy kv_media_insert_own on storage.objects
      for insert to authenticated
      with check (
        bucket_id in ('media', 'claims')
        and (storage.foldername(name))[1] = (select auth.uid())::text
        and (select identity.can_participate((select auth.uid())))
      )
  $p$;
  -- Reading: public URLs serve the media bucket; claim proof only to its
  -- owner and moderators.
  execute $p$
    create policy kv_claims_select on storage.objects
      for select to authenticated
      using (
        bucket_id = 'claims'
        and (
          (storage.foldername(name))[1] = (select auth.uid())::text
          or (select identity.has_role((select auth.uid()), 'moderator'))
          or (select identity.has_role((select auth.uid()), 'admin'))
        )
      )
  $p$;
  execute $p$
    create policy kv_media_select_own on storage.objects
      for select to authenticated
      using (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text)
  $p$;
end
$$;

-- Register an upload -----------------------------------------------------------------

-- Records a photo the caller just uploaded and returns its id. The files must
-- already be in Storage under the caller's folder.
create function media.register_media(
  account uuid, media_id uuid, purpose text, width integer, height integer, bytes integer
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  bucket text := case when register_media.purpose = 'claim' then 'claims' else 'media' end;
  folder text := register_media.account::text || '/' || register_media.media_id::text;
  needed text[] := case when register_media.purpose = 'claim' then array['full.jpg']
                        else array['thumb.jpg', 'feed.jpg', 'full.jpg'] end;
  found_files integer;
begin
  perform identity.require_participant(register_media.account);
  if register_media.purpose not in ('avatar', 'post', 'group', 'claim')
     or register_media.bytes is null
     or register_media.bytes > kernel.config_int('media.max_bytes', 10485760) then
    raise exception 'kv:invalid';
  end if;

  if to_regclass('storage.objects') is not null then
    execute 'select count(*) from storage.objects o
             where o.bucket_id = $1 and o.name = any($2)'
      into found_files
      using bucket, array(select folder || '/' || f from unnest(needed) f);
    if found_files < cardinality(needed) then
      raise exception 'kv:not_found';
    end if;
  end if;

  insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
  values (register_media.media_id, register_media.account, register_media.purpose, bucket,
          folder, register_media.width, register_media.height, register_media.bytes);

  perform kernel.emit('media.registered', jsonb_build_object(
    'media_id', register_media.media_id, 'purpose', register_media.purpose));
  return register_media.media_id;
exception
  when unique_violation then
    raise exception 'kv:conflict';
  when check_violation then
    raise exception 'kv:invalid';
end
$$;

-- Cleanup ------------------------------------------------------------------------------

-- Media older than the grace period that no referrer column mentions.
create function media.orphans(n integer default 100)
returns table (media_id uuid, bucket text, path text)
language plpgsql
stable
set search_path = ''
as $$
declare
  r record;
  refs text := '';
begin
  for r in
    select x.table_schema, x.table_name, x.column_name, c.data_type
    from media.referrers x
    join information_schema.columns c
      on c.table_schema = x.table_schema and c.table_name = x.table_name
     and c.column_name = x.column_name
  loop
    refs := refs || format(
      case when r.data_type = 'ARRAY'
        then ' and not exists (select from %I.%I t where m.media_id = any(t.%I))'
        else ' and not exists (select from %I.%I t where t.%I = m.media_id)' end,
      r.table_schema, r.table_name, r.column_name);
  end loop;

  return query execute format(
    'select m.media_id, m.bucket, m.path from media.media m
     where m.created_at < now() - make_interval(hours => $1) %s
     order by m.created_at limit $2', refs)
    using kernel.config_int('media.orphan_grace_hours', 24), greatest(1, least(coalesce(n, 100), 500));
end
$$;

create function media.forget(ids uuid[])
returns integer
language plpgsql
set search_path = ''
as $$
declare
  removed integer;
begin
  delete from media.media m where m.media_id = any(forget.ids);
  get diagnostics removed = row_count;
  return removed;
end
$$;

-- Calls media-cleanup with the cron secret, like kernel.dispatch_tick. Does
-- nothing until kv_functions_url and kv_cron_secret are in Vault.
create function media.cleanup_tick()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  base_url text;
  secret text;
begin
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
  return net.http_post(
    url := rtrim(base_url, '/') || '/media-cleanup',
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
    timeout_milliseconds := 5000
  );
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-media-cleanup', '30 9 * * *', 'select media.cleanup_tick()');
  end if;
end
$$;

revoke execute on all functions in schema media from public, anon, authenticated;
grant execute on all functions in schema media to service_role;

-- api ---------------------------------------------------------------------------------

insert into kernel.write_rpcs (object) values
  ('api.register_media(uuid,text,integer,integer,integer)'),
  ('media.register_media(uuid,uuid,text,integer,integer,integer)')
on conflict do nothing;

create function api.register_media(
  media_id uuid, purpose text, width integer, height integer, bytes integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  return media.register_media(caller, register_media.media_id, register_media.purpose,
                              register_media.width, register_media.height, register_media.bytes);
end
$$;

-- Photo details for the app (size and shape before the image loads).
create view api.media_view with (security_invoker = true) as
select m.media_id, m.purpose, m.bucket, m.path, m.width, m.height
from media.media m;

-- Server only (media-cleanup).
create function api.media_orphans(n integer default 100)
returns table (media_id uuid, bucket text, path text)
language sql
security definer
set search_path = ''
as $$
  select * from media.orphans(media_orphans.n)
$$;

create function api.media_forget(ids uuid[])
returns integer
language sql
security definer
set search_path = ''
as $$
  select media.forget(media_forget.ids)
$$;

revoke all on api.media_view from public, anon, authenticated;
grant select on api.media_view to authenticated, service_role;
revoke execute on function api.register_media(uuid, text, integer, integer, integer),
  api.media_orphans(integer), api.media_forget(uuid[]) from public, anon, authenticated;
grant execute on function api.register_media(uuid, text, integer, integer, integer)
  to authenticated, service_role;
grant execute on function api.media_orphans(integer), api.media_forget(uuid[]) to service_role;

-- 0156 photo backup: a copy of members' photos outside Supabase.
--
-- Supabase's daily backup holds the database and not the files in Storage, so a photo
-- lost there was lost for good. Once a day the photo-backup function copies new photos to
-- a private bucket at another company (docs/runbook/photo-backup.md). It does nothing
-- until its two secrets are set.
--
--   media.backups                 one row per file: noted before it is sent, so that a run
--                                 that dies halfway leaves no copy nobody knows of.
--   media.backup_claim(n)         notes new files, marks what the app no longer has, and
--                                 lists the files to copy.
--   media.backup_copied(files)    they are copied.
--   media.backup_expired(n)       copies to delete: media.backup_keep_days (14) after the
--                                 photo's record went, by clean-up or an account's erasure.
--                                 Longer than Supabase keeps a database backup (7 days),
--                                 so a restored database still finds its photos.
--   media.backup_forget(files)    those copies are deleted.
--   media.backup_missing(n)       photos the app still has a record of, copied, and gone
--                                 from Storage: what a restore puts back. Their copies
--                                 are never listed as expired.
--   media.backup_state()          for the health check: photos over a day old without a
--                                 copy, and photos missing.
--   media.backup_tick(restore)    calls the function; cron daily, restore by hand.
--
-- Only registered photos in `media` and `posts`. Claim proof and feedback screenshots are
-- private papers with a short use, so they stay out.
--
-- Security summary: one new table, RLS on, service_role only. Every function here is
-- service_role only. No member can read or change anything new.

insert into kernel.config (key, value) values
  ('media.backup_keep_days', '14')
on conflict (key) do nothing;

create table media.backups (
  bucket text not null check (bucket in ('media', 'posts')),
  name text not null,
  -- Folder of the photo in media.media: <account>/<media id>.
  path text not null,
  noted_at timestamptz not null default now(),
  copied_at timestamptz,
  -- When the photo's record was first seen to be gone.
  gone_at timestamptz,
  primary key (bucket, name)
);
create index backups_waiting on media.backups (noted_at) where copied_at is null;
create index backups_gone on media.backups (gone_at) where gone_at is not null;
alter table media.backups enable row level security;
revoke all on media.backups from public, anon, authenticated;
grant select, insert, update, delete on media.backups to service_role;

create function media.backup_claim(n integer default 1000)
returns table (bucket text, name text)
language plpgsql
set search_path = ''
as $$
declare
  most integer := greatest(1, least(coalesce(n, 1000), 1000));
begin
  update media.backups b
  set gone_at = case when seen.kept then null else now() end
  from (select x.bucket, x.name, exists (
          select from media.media m where m.bucket = x.bucket and m.path = x.path) as kept
        from media.backups x) seen
  where b.bucket = seen.bucket and b.name = seen.name and seen.kept = (b.gone_at is not null);

  if to_regclass('storage.objects') is null then
    return;
  end if;
  execute
    'insert into media.backups (bucket, name, path)
     select o.bucket_id, o.name, m.path
     from storage.objects o
     join media.media m
       on m.bucket = o.bucket_id and m.path = substring(o.name from ''^([^/]+/[^/]+)/'')
     where o.bucket_id in (''media'', ''posts'')
       and not exists (select from media.backups b where b.bucket = o.bucket_id and b.name = o.name)
     order by o.created_at, o.name limit $1
     on conflict do nothing' using most;
  return query execute
    'select b.bucket, b.name from media.backups b
     where b.copied_at is null and b.gone_at is null
       and exists (select from storage.objects o where o.bucket_id = b.bucket and o.name = b.name)
     order by b.noted_at, b.name limit $1' using most;
end
$$;

create function media.backup_copied(files jsonb)
returns integer
language sql
set search_path = ''
as $$
  with done as (
    update media.backups b set copied_at = now()
    from jsonb_to_recordset(backup_copied.files) f (bucket text, name text)
    where b.bucket = f.bucket and b.name = f.name
    returning 1)
  select count(*)::integer from done
$$;

create function media.backup_expired(n integer default 200)
returns table (bucket text, name text)
language sql
stable
set search_path = ''
as $$
  select b.bucket, b.name from media.backups b
  where b.gone_at < now() - make_interval(
          days => greatest(8, kernel.config_int('media.backup_keep_days', 14)))
    and not exists (select from media.media m where m.bucket = b.bucket and m.path = b.path)
  order by b.gone_at, b.name
  limit greatest(1, least(coalesce(backup_expired.n, 200), 1000))
$$;

create function media.backup_forget(files jsonb)
returns integer
language sql
set search_path = ''
as $$
  with done as (
    delete from media.backups b
    using jsonb_to_recordset(backup_forget.files) f (bucket text, name text)
    where b.bucket = f.bucket and b.name = f.name and b.gone_at is not null
    returning 1)
  select count(*)::integer from done
$$;

create function media.backup_missing(n integer default 1000)
returns table (bucket text, name text)
language plpgsql
stable
set search_path = ''
as $$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  return query execute
    'select b.bucket, b.name from media.backups b
     join media.media m on m.bucket = b.bucket and m.path = b.path
     where b.copied_at is not null
       and not exists (select from storage.objects o where o.bucket_id = b.bucket and o.name = b.name)
     order by b.copied_at, b.name limit $1'
    using greatest(1, least(coalesce(n, 1000), 1000));
end
$$;

create function media.backup_state()
returns table (overdue integer, missing integer)
language plpgsql
stable
set search_path = ''
as $$
begin
  if to_regclass('storage.objects') is null then
    return query select 0, 0;
    return;
  end if;
  return query execute
    'select (select count(*)::integer
             from storage.objects o
             join media.media m
               on m.bucket = o.bucket_id and m.path = substring(o.name from ''^([^/]+/[^/]+)/'')
             where o.bucket_id in (''media'', ''posts'')
               and greatest(o.created_at, m.created_at) < now() - interval ''1 day''
               and not exists (select from media.backups b
                               where b.bucket = o.bucket_id and b.name = o.name
                                 and b.copied_at is not null)),
            (select count(*)::integer
             from media.backups b
             join media.media m on m.bucket = b.bucket and m.path = b.path
             where b.copied_at is not null
               and not exists (select from storage.objects o
                               where o.bucket_id = b.bucket and o.name = b.name))';
end
$$;

-- Asks photo-backup to run. With restore, it puts missing photos back instead:
-- `select media.backup_tick(true);` from the SQL editor.
create function media.backup_tick(restore boolean default false)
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
    url := rtrim(base_url, '/') || '/photo-backup',
    body := jsonb_build_object('restore', backup_tick.restore),
    headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
    timeout_milliseconds := 140000
  );
end
$$;

-- After the daily clean-up (09:30 UTC) and the account purge (09:00 UTC).
do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-photo-backup', '0 10 * * *', 'select media.backup_tick()');
  end if;
end
$$;

insert into ops.expectations
  (key, kind, subject, cron_job, watched, warn_after, fail_after, fail_count, level, owner, runbook)
values
  ('job_photo_backup', 'job', 'photo-backup', 'kv-photo-backup', true,
   '25 hours', '28 hours', 1, 'ticket', 'logan', 'docs/runbook/photo-backup.md');

-- Privileges and api wrappers (service role only) ---------------------------------------------

revoke execute on function
  media.backup_claim(integer), media.backup_copied(jsonb), media.backup_expired(integer),
  media.backup_forget(jsonb), media.backup_missing(integer), media.backup_state(),
  media.backup_tick(boolean)
from public, anon, authenticated, service_role;

create function api.photo_backup_claim(n integer default 1000)
returns table (bucket text, name text)
language sql
security definer
set search_path = ''
as $$ select * from media.backup_claim(photo_backup_claim.n) $$;

create function api.photo_backup_copied(files jsonb)
returns integer
language sql
security definer
set search_path = ''
as $$ select media.backup_copied(photo_backup_copied.files) $$;

create function api.photo_backup_expired(n integer default 200)
returns table (bucket text, name text)
language sql
stable
security definer
set search_path = ''
as $$ select * from media.backup_expired(photo_backup_expired.n) $$;

create function api.photo_backup_forget(files jsonb)
returns integer
language sql
security definer
set search_path = ''
as $$ select media.backup_forget(photo_backup_forget.files) $$;

create function api.photo_backup_missing(n integer default 1000)
returns table (bucket text, name text)
language sql
stable
security definer
set search_path = ''
as $$ select * from media.backup_missing(photo_backup_missing.n) $$;

create function api.photo_backup_state()
returns table (overdue integer, missing integer)
language sql
stable
security definer
set search_path = ''
as $$ select * from media.backup_state() $$;

revoke execute on function
  api.photo_backup_claim(integer), api.photo_backup_copied(jsonb),
  api.photo_backup_expired(integer), api.photo_backup_forget(jsonb),
  api.photo_backup_missing(integer), api.photo_backup_state()
from public, anon, authenticated;
grant execute on function
  api.photo_backup_claim(integer), api.photo_backup_copied(jsonb),
  api.photo_backup_expired(integer), api.photo_backup_forget(jsonb),
  api.photo_backup_missing(integer), api.photo_backup_state()
to service_role;

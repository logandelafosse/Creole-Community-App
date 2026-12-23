-- 0075 unregistered uploads (#170): media-cleanup also removes files in Storage that
-- were uploaded and never registered with api.register_media.
--
-- A member may upload into their own folder of media, claims and posts, but only a
-- registered upload gets a media.media row, so media.orphans() never saw the rest.
-- Nothing here caps uploads per account; that value is Logan's decision.
--
-- media.unregistered_uploads(n): objects of those buckets, older than
--   media.orphan_grace_hours (an upload in progress registers right after uploading),
--   shaped <account uuid>/<media uuid>/<file>, whose folder has no media.media row
--   in that bucket. Oldest first, at most n (1 to 500, default 100).
-- media.unrecognised_uploads(): how many old objects have another shape. They are
--   counted, never listed and never deleted.
-- Both return nothing when this database has no Storage tables, as register_media does.
--
-- Security summary: the two media functions are security invoker; the two thin api
-- wrappers are security definer. All pin search_path to '' and are executable by
-- service_role only.

create function media.unregistered_uploads(n integer default 100)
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
    'select o.bucket_id::text, o.name::text from storage.objects o
     where o.bucket_id in (''media'', ''claims'', ''posts'')
       and o.created_at < now() - make_interval(hours => $1)
       and o.name ~ $3
       and not exists (
         select from media.media m
         where m.bucket = o.bucket_id and m.path = substring(o.name from ''^[^/]+/[^/]+''))
     order by o.created_at, o.name limit $2'
    using kernel.config_int('media.orphan_grace_hours', 24),
          greatest(1, least(coalesce(n, 100), 500)),
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/';
end
$$;

create function media.unrecognised_uploads()
returns integer
language plpgsql
stable
set search_path = ''
as $$
declare
  total integer := 0;
begin
  if to_regclass('storage.objects') is null then
    return 0;
  end if;
  execute
    'select count(*)::integer from storage.objects o
     where o.bucket_id in (''media'', ''claims'', ''posts'')
       and o.created_at < now() - make_interval(hours => $1)
       and o.name !~ $2'
    into total
    using kernel.config_int('media.orphan_grace_hours', 24),
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/';
  return total;
end
$$;

-- Server only (media-cleanup).
create function api.media_unregistered_uploads(n integer default 100)
returns table (bucket text, name text)
language sql
security definer
set search_path = ''
as $$
  select * from media.unregistered_uploads(media_unregistered_uploads.n)
$$;

create function api.media_unrecognised_uploads()
returns integer
language sql
security definer
set search_path = ''
as $$
  select media.unrecognised_uploads()
$$;

revoke execute on function media.unregistered_uploads(integer), media.unrecognised_uploads(),
  api.media_unregistered_uploads(integer), api.media_unrecognised_uploads()
  from public, anon, authenticated;
grant execute on function media.unregistered_uploads(integer), media.unrecognised_uploads(),
  api.media_unregistered_uploads(integer), api.media_unrecognised_uploads() to service_role;

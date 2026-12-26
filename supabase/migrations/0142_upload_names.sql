-- 0142 upload names: Storage takes a member's upload only under the names the app writes.
--
-- The app uploads <account>/<media id>/<size>.jpg: thumb and feed for profile, page, group
-- and post photos (full too, from a build older than 0088), full alone for claim proof and
-- feedback screenshots. The upload policy checked only the first folder, and the daily
-- clean-up knows an unused file by that shape, so a file under another name was counted
-- and never removed.
--
--   kv_media_insert_own           the whole name is checked: the member's own folder, a
--                                 media id in lower case, and a file name of that bucket.
--   media.unregistered_uploads(n) also lists old files of any other shape, which can only
--                                 be there from before this file, or put there by hand.
--   media.unrecognised_uploads()  unchanged. media-cleanup asks after removing, so the
--                                 count is what is left for its next runs.
--
-- Security summary: one Storage insert policy narrowed; one function rewritten with its
-- grants kept (service_role only).

do $$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  execute $p$
    alter policy kv_media_insert_own on storage.objects
      with check (
        bucket_id in ('media', 'claims', 'posts', 'feedback')
        and (storage.foldername(name))[1] = (select auth.uid())::text
        and name ~ '^[^/]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(thumb|feed|full)\.jpg$'
        and (bucket_id in ('media', 'posts') or name like '%/full.jpg')
        and (select identity.can_participate((select auth.uid())))
      )
  $p$;
end
$$;

-- As 0081 left it, without the test of the name's shape: a file belongs to a photo only
-- inside the folder of a media.media row of that bucket.
create or replace function media.unregistered_uploads(n integer default 100)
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
     where o.bucket_id in (''media'', ''claims'', ''posts'', ''feedback'')
       and o.created_at < now() - make_interval(hours => $1)
       and not exists (
         select from media.media m
         where m.bucket = o.bucket_id and m.path = substring(o.name from ''^([^/]+/[^/]+)/''))
     order by o.created_at, o.name limit $2'
    using kernel.config_int('media.orphan_grace_hours', 24),
          greatest(1, least(coalesce(n, 100), 500));
end
$$;

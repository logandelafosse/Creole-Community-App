-- 0072 private post photos (#169, part 2): post photos move to a private Storage
-- bucket whose read policy follows post visibility.
--
-- Until now post photos sat in the public `media` bucket, so anyone holding a
-- URL could open a photo from a private-group, held, hidden or deleted post.
-- Part 1 made the app load post photos through short-lived signed links; this
-- makes the server refuse them:
--   posts (private): <account>/<media id>/{thumb,feed,full}.jpg
-- A member writes only under their own folder, as in media and claims. A member
-- reads an object in `posts` when it is in their own folder (the composer's
-- preview, before the post exists), or when a post they can see holds that
-- media id. "A post they can see" is decided by content.visible_to, the one rule
-- (invariant 2); nothing here re-implements it.
--
-- Avatars and group photos stay in `media`; claim proof stays in `claims`.
-- No data moves: the hosted databases are empty. A local database may still hold
-- media rows with purpose 'post' in bucket 'media' from before this file; they
-- are left as they are (the new check does not look at old rows) and still work.
--
-- Security summary: one new private bucket; one new Storage read policy
-- (kv_posts_select) and its helper content.post_photo_visible (security definer,
-- search_path pinned, executable by authenticated only) in the content section
-- below; the upload policy kv_media_insert_own now covers `posts`.

-- media --------------------------------------------------------------------------

alter table media.media drop constraint media_bucket_check;
alter table media.media add constraint media_bucket_check
  check (bucket in ('media', 'claims', 'posts'));
alter table media.media drop constraint media_check1;
-- not valid: old local rows (purpose 'post' in 'media') are not rechecked.
alter table media.media add constraint media_purpose_bucket_check
  check ((bucket = 'claims') = (purpose = 'claim') and (bucket = 'posts') = (purpose = 'post'))
  not valid;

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
      values ('posts', 'posts', false, 10485760, array['image/jpeg'])
      on conflict (id) do nothing
    $b$;
  elsif exists (
    select from information_schema.columns
    where table_schema = 'storage' and table_name = 'buckets' and column_name = 'public'
  ) then
    execute $b$
      insert into storage.buckets (id, name, public) values ('posts', 'posts', false)
      on conflict (id) do nothing
    $b$;
  else
    execute $b$
      insert into storage.buckets (id, name) values ('posts', 'posts') on conflict (id) do nothing
    $b$;
  end if;

  -- Uploads: members who may take part, into their own folder only (0011).
  execute $p$
    alter policy kv_media_insert_own on storage.objects
      with check (
        bucket_id in ('media', 'claims', 'posts')
        and (storage.foldername(name))[1] = (select auth.uid())::text
        and (select identity.can_participate((select auth.uid())))
      )
  $p$;
end
$$;

-- As 0014 left it, with post photos going to the posts bucket.
create or replace function media.register_media(
  account uuid, media_id uuid, purpose text, width integer, height integer, bytes integer
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  bucket text := case register_media.purpose
    when 'claim' then 'claims' when 'post' then 'posts' else 'media' end;
  folder text := register_media.account::text || '/' || register_media.media_id::text;
  needed text[] := case when register_media.purpose = 'claim' then array['full.jpg']
                        else array['thumb.jpg', 'feed.jpg', 'full.jpg'] end;
  found_files integer;
begin
  perform identity.require_participant(register_media.account);
  perform moderation.require(moderation.admit(
    case when register_media.purpose = 'avatar' then 'profile' else register_media.purpose end));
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

-- content ------------------------------------------------------------------------

-- Which post holds media id X, for the read policy below.
create index posts_photos on content.posts using gin (photo_media_ids);

-- True when the caller can see a post that holds this media id. A definer so the
-- index finds the posts first and content.visible_to then runs on those few; as
-- the caller, RLS would run visible_to on every post before the index could
-- narrow the search. It answers only for auth.uid(), and only yes or no.
create function content.post_photo_visible(media uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
-- The @> estimate under EXISTS lets the planner bet on a seq scan; the photo lookup must stay an index lookup on every Storage read.
set enable_seqscan = off
as $$
  select exists (
    select from content.posts p
    where p.photo_media_ids @> array[post_photo_visible.media]
      and content.visible_to(auth.uid(), p))
$$;
revoke all on function content.post_photo_visible(uuid) from public, anon;
grant execute on function content.post_photo_visible(uuid) to authenticated;

do $$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  -- The folder's second part is the media id; a name that is not a UUID matches
  -- no post.
  execute $p$
    create policy kv_posts_select on storage.objects
      for select to authenticated
      using (
        bucket_id = 'posts'
        and (select identity.can_participate((select auth.uid())))
        and (
          (storage.foldername(name))[1] = (select auth.uid())::text
          or content.post_photo_visible(
            case when (storage.foldername(name))[2]
                      ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 then (storage.foldername(name))[2]::uuid end)
        )
      )
  $p$;
end
$$;

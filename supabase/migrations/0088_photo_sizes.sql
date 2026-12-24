-- 0088 photo sizes: profile, page, group and post photos are stored at 240 and 1080
-- pixels only. No screen shows a larger one, and the 2048 file was about three quarters
-- of each photo's bytes (storage plan, step 1; Logan agreed on 2026-12-24).
--
-- register_media now needs thumb.jpg and feed.jpg for those photos. An app version from
-- before this change still uploads full.jpg too and still registers: extra files are
-- allowed, and cleanup and account deletion remove them with the rest. Claim proof and
-- feedback screenshots keep their one full.jpg.
--
-- Apply this before members get the app version that stops sending full.jpg: until then
-- the server answers that version kv:not_found.

-- As 0081 left it, without full.jpg for photos.
create or replace function media.register_media(
  account uuid, media_id uuid, purpose text, width integer, height integer, bytes integer
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  bucket text := case register_media.purpose
    when 'claim' then 'claims' when 'post' then 'posts' when 'feedback' then 'feedback'
    else 'media' end;
  folder text := register_media.account::text || '/' || register_media.media_id::text;
  needed text[] := case when register_media.purpose in ('claim', 'feedback') then array['full.jpg']
                        else array['thumb.jpg', 'feed.jpg'] end;
  found_files integer;
begin
  perform identity.require_participant(register_media.account);
  perform moderation.require(moderation.admit(
    case when register_media.purpose = 'avatar' then 'profile' else register_media.purpose end));
  if register_media.purpose not in ('avatar', 'post', 'group', 'claim', 'feedback')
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

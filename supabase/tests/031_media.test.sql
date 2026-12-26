-- K35: photo records, who reads them, and cleanup of unused uploads.
begin;
select plan(27);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- Puts the files of one upload in Storage (when this database has Storage): the ones the
-- app sends for the bucket, or those named.
create function pg_temp.upload(account uuid, media_id uuid, bucket text, files text[] default null)
returns void
language plpgsql as $$
declare
  f text;
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  foreach f in array coalesce(files, case when bucket = 'claims' then array['full.jpg']
                                          else array['thumb.jpg', 'feed.jpg'] end) loop
    execute 'insert into storage.objects (bucket_id, name) values ($1, $2)'
      using bucket, account::text || '/' || media_id::text || '/' || f;
  end loop;
end $$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset mod_
select tests.make_account() as id \gset gate_
insert into identity.roles (account_id, role) values (:'mod_id', 'moderator');

select gen_random_uuid() as id \gset avatar_
select gen_random_uuid() as id \gset claim_
select gen_random_uuid() as id \gset missing_
select gen_random_uuid() as id \gset nowidth_
select pg_temp.upload(:'a_id', :'avatar_id', 'media');
select pg_temp.upload(:'a_id', :'nowidth_id', 'posts');
select pg_temp.upload(:'a_id', :'claim_id', 'claims');
select gen_random_uuid() as id \gset three_
select gen_random_uuid() as id \gset half_
select gen_random_uuid() as id \gset large_
select gen_random_uuid() as id \gset small_
select pg_temp.upload(:'a_id', :'three_id', 'posts', array['thumb.jpg', 'feed.jpg', 'full.jpg']);
select pg_temp.upload(:'a_id', :'half_id', 'posts', array['thumb.jpg']);
select pg_temp.upload(:'a_id', :'large_id', 'media', array['full.jpg']);
select pg_temp.upload(:'a_id', :'small_id', 'claims', array['thumb.jpg', 'feed.jpg']);

-- Registering.
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''avatar'', 640, 480, 50000)::text', :'avatar_id')),
  :'avatar_id', 'a member registers an uploaded photo');
select is(
  (select row(owner_account_id = :'a_id', bucket, path)::text from media.media where media_id = :'avatar_id'),
  format('(t,media,%s/%s)', :'a_id', :'avatar_id'), 'stored under their own folder in the public bucket');
select ok(
  exists (select from kernel.domain_events
          where event_type = 'media.registered' and payload ->> 'media_id' = :'avatar_id'),
  'and an event is recorded');
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''claim'', 800, 600, 90000)::text', :'claim_id')),
  :'claim_id', 'claim proof registers too');
select is(
  (select bucket from media.media where media_id = :'claim_id'), 'claims',
  'into the private bucket');

-- Refusals.
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''avatar'', 640, 480, 50000)::text', :'avatar_id')),
  'kv:conflict', 'the same photo twice is refused');
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''banner'', 640, 480, 50000)::text', gen_random_uuid())),
  'kv:invalid', 'an unknown purpose is refused');
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''post'', 640, 480, 20000000)::text', gen_random_uuid())),
  'kv:invalid', 'a file over the size limit is refused');
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''post'', 0, 480, 5000)::text', :'nowidth_id')),
  'kv:invalid', 'a photo with no width is refused');
select is(
  pg_temp.as_account(:'gate_id', format(
    'select api.register_media(%L, ''avatar'', 640, 480, 5000)::text', gen_random_uuid())),
  'kv:not_active', 'an account at the gate cannot register photos');
select ok(
  not has_function_privilege('anon', 'api.register_media(uuid,text,integer,integer,integer)', 'execute'),
  'visitors cannot call register_media');
select case when to_regclass('storage.objects') is null
  then skip('no Storage in this database', 1)
  else is(
    pg_temp.as_account(:'a_id', format(
      'select api.register_media(%L, ''post'', 640, 480, 5000)::text', :'missing_id')),
    'kv:not_found', 'a photo whose files were never uploaded is refused')
  end;

-- The files each kind of photo needs (0088).
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''post'', 2048, 1536, 90000)::text', :'three_id')),
  :'three_id', 'an older app that still sends full.jpg registers too');
select case when to_regclass('storage.objects') is null
  then skip('no Storage in this database', 3)
  else collect_tap(
    is(pg_temp.as_account(:'a_id', format(
        'select api.register_media(%L, ''post'', 1080, 810, 5000)::text', :'half_id')),
      'kv:not_found', 'a photo without its 1080 file is refused'),
    is(pg_temp.as_account(:'a_id', format(
        'select api.register_media(%L, ''avatar'', 1080, 810, 5000)::text', :'large_id')),
      'kv:not_found', 'a photo with only full.jpg is refused'),
    is(pg_temp.as_account(:'a_id', format(
        'select api.register_media(%L, ''claim'', 1080, 810, 5000)::text', :'small_id')),
      'kv:not_found', 'claim proof without full.jpg is refused'))
  end;

-- Reading.
select is(
  pg_temp.as_account(:'b_id', format(
    'select row(purpose, width, height)::text from api.media_view where media_id = %L', :'avatar_id')),
  null, 'another member reads nothing of a photo not in use yet');
update actors.member_profiles set avatar_media_id = :'avatar_id'
where actor_id = actors.actor_of(:'a_id');
select is(
  pg_temp.as_account(:'b_id', format(
    'select row(purpose, width, height)::text from api.media_view where media_id = %L', :'avatar_id')),
  '(avatar,640,480)', 'and its details once it is the member''s profile photo');
update actors.member_profiles set avatar_media_id = null
where actor_id = actors.actor_of(:'a_id');
select is(
  pg_temp.as_account(:'b_id', format(
    'select count(*)::text from api.media_view where media_id = %L', :'claim_id')),
  '0', 'but not someone else''s claim proof');
select is(
  pg_temp.as_account(:'a_id', format(
    'select count(*)::text from api.media_view where media_id = %L', :'claim_id')),
  '1', 'the owner reads their claim proof');
select is(
  pg_temp.as_account(:'mod_id', format(
    'select count(*)::text from api.media_view where media_id = %L', :'claim_id')),
  '1', 'and so do moderators');
select is(
  pg_temp.as_account(:'gate_id', 'select count(*)::text from api.media_view'),
  '0', 'an account at the gate reads nothing');

-- Cleanup.
select is(
  (select count(*)::integer from media.orphans() where media_id in (:'avatar_id', :'claim_id')),
  0, 'new uploads get a grace period');
update media.media set created_at = now() - interval '2 days'
where media_id in (:'avatar_id', :'claim_id');
update actors.member_profiles set avatar_media_id = :'avatar_id'
where actor_id = actors.actor_of(:'a_id');
select is(
  (select array_agg(media_id::text order by media_id) from media.orphans()
   where media_id in (:'avatar_id', :'claim_id')),
  array[:'claim_id'::text], 'old unused uploads are orphans, a profile photo in use is not');
select is(
  pg_temp.as_account(:'a_id', 'select count(*)::text from api.media_orphans()'),
  'permission denied for function media_orphans', 'members cannot list orphans');
select is(media.forget(array[:'claim_id'::uuid]), 1, 'forget removes the record');

select case when to_regclass('storage.objects') is null
  then skip('no Storage in this database', 1)
  else is(
    (select count(*)::integer from pg_policies
     where schemaname = 'storage' and tablename = 'objects' and policyname like 'kv\_%'),
    6, 'Storage has the upload and read policies')
  end;

select * from finish();
rollback;

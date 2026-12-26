-- 0142: Storage takes uploads under the names the app writes, and the daily clean-up
-- also lists old files of any other shape.
begin;
select plan(30);

-- 'stored' or 'refused': an upload by the account under that whole name. The insert returns
-- nothing, so only the upload policy decides, not the one for reading files.
create function pg_temp.upload_as(account uuid, bucket text, file text) returns text
language plpgsql as $$
begin
  perform tests.set_member(account);
  insert into storage.objects (bucket_id, name) values (bucket, file);
  perform tests.reset_role();
  return 'stored';
exception when others then
  perform tests.reset_role();
  return case when sqlerrm like 'new row violates row-level security%' then 'refused' else sqlerrm end;
end $$;

-- The same under a name in the account's own folder.
create function pg_temp.upload(account uuid, bucket text, rest text) returns text
language sql as $$
  select pg_temp.upload_as(account, bucket, account::text || '/' || rest)
$$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select gen_random_uuid() as id \gset m_

-- What the app writes (packages/media): thumb and feed; full for claims and feedback, and
-- for photos from a build older than 0088.
select is(pg_temp.upload(:'a_id', b, :'m_id' || '/' || f), 'stored', format('%s takes %s', b, f))
from (values ('media', 'thumb.jpg'), ('media', 'feed.jpg'), ('media', 'full.jpg'),
             ('posts', 'thumb.jpg'), ('posts', 'feed.jpg'), ('posts', 'full.jpg'),
             ('claims', 'full.jpg'), ('feedback', 'full.jpg')) x (b, f);

-- Any other name.
select is(pg_temp.upload(:'a_id', 'media', rest), 'refused', what)
from (values
  ('photo.jpg', 'a file right in the member''s folder is refused'),
  ('notes/full.jpg', 'a folder that is not a media id is refused'),
  (upper(gen_random_uuid()::text || 'A') || '/full.jpg', 'a longer id is refused'),
  ('ABCDEF12-0000-4000-8000-00000000000A/full.jpg', 'an id in upper case is refused'),
  (gen_random_uuid()::text || '/other.jpg', 'another file name is refused'),
  (gen_random_uuid()::text || '/full.png', 'another file type is refused'),
  (gen_random_uuid()::text || '/sub/full.jpg', 'a deeper folder is refused'),
  (gen_random_uuid()::text || '/', 'an empty file name is refused'),
  (gen_random_uuid()::text || E'/full.jpg\n', 'a name with a line break is refused')) x (rest, what);
select is(pg_temp.upload(:'a_id', b, gen_random_uuid()::text || '/thumb.jpg'), 'refused',
  b || ' takes full.jpg only')
from unnest(array['claims', 'feedback']) b;
select is(pg_temp.upload_as(:'a_id', 'media', :'b_id' || '/' || gen_random_uuid() || '/full.jpg'),
  'refused', 'someone else''s folder is refused');
select tests.make_member() as id \gset s_
select identity.advance(:'s_id', 'suspend') as state \gset susp_
select is(pg_temp.upload(:'s_id', 'media', gen_random_uuid()::text || '/full.jpg'), 'refused',
  'a suspended member''s own folder takes nothing');

-- Clean-up. The young uploads above are not listed yet.
select is((select count(*)::int from media.unregistered_uploads(500)), 0, 'a new upload has a day to be registered');

create function pg_temp.put(bucket text, name text, age interval) returns void
language sql as $$
  insert into storage.objects (bucket_id, name, created_at) values (bucket, name, now() - age)
$$;
insert into storage.buckets (id, name) values ('other', 'other');
select gen_random_uuid() as id \gset reg_
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
values (:'reg_id', :'a_id', 'post', 'posts', :'a_id' || '/' || :'reg_id', 10, 10, 100);
select pg_temp.put('posts', :'a_id' || '/' || :'reg_id' || '/feed.jpg', interval '3 days'),
       pg_temp.put('posts', :'a_id' || '/' || :'reg_id' || '/old-name.jpg', interval '3 days'),
       pg_temp.put('posts', :'a_id' || '/' || :'reg_id', interval '4 days'),
       pg_temp.put('media', 'stray.jpg', interval '5 days'),
       pg_temp.put('media', :'a_id' || '/photo.jpg', interval '6 days'),
       pg_temp.put('claims', upper(:'a_id' || '/' || :'reg_id') || '/full.jpg', interval '7 days'),
       pg_temp.put('feedback', :'a_id' || '/a/b/c/d.jpg', interval '8 days'),
       pg_temp.put('media', 'young.jpg', interval '1 hour'),
       pg_temp.put('other', 'stray.jpg', interval '9 days');
select is(
  (select array_agg(bucket || ':' || name order by ord) from media.unregistered_uploads(500)
     with ordinality u (bucket, name, ord)),
  array['feedback:' || :'a_id' || '/a/b/c/d.jpg',
        'claims:' || upper(:'a_id' || '/' || :'reg_id') || '/full.jpg',
        'media:' || :'a_id' || '/photo.jpg',
        'media:stray.jpg',
        'posts:' || :'a_id' || '/' || :'reg_id'],
  'old files of any other shape are listed, oldest first; young ones and other buckets are not');
select is(
  (select count(*)::int from media.unregistered_uploads(500) where name like :'a_id' || '/' || :'reg_id' || '/%'),
  0, 'a registered photo keeps every file in its folder');
select is(media.unrecognised_uploads(), 5, 'the count of other shapes is as before');
select is(media.forget(array[:'reg_id'::uuid]), 1, 'once the photo is forgotten');
select is(
  (select count(*)::int from media.unregistered_uploads(500) where name like :'a_id' || '/' || :'reg_id' || '/%'),
  2, 'what is left in its folder is listed too');
delete from storage.objects o using media.unregistered_uploads(500) u
where o.bucket_id = u.bucket and o.name = u.name;
select is(media.unrecognised_uploads(), 0, 'removing what is listed leaves none behind');

select ok(not has_function_privilege('authenticated', 'media.unregistered_uploads(integer)', 'execute')
  and not has_function_privilege('anon', 'media.unregistered_uploads(integer)', 'execute')
  and has_function_privilege('service_role', 'media.unregistered_uploads(integer)', 'execute'),
  'only the server reads the list');
select is((select polname::text from pg_policy where polrelid = 'storage.objects'::regclass
             and polcmd = 'a'), 'kv_media_insert_own', 'one policy decides uploads');

select * from finish();
rollback;

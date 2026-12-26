-- #170: files uploaded to Storage and never registered are found for removal.
begin;
select plan(15);

create function pg_temp.put(bucket text, name text, age interval) returns void
language sql as $$
  insert into storage.objects (bucket_id, name, created_at) values (bucket, name, now() - age)
$$;

insert into storage.buckets (id, name) values ('other', 'other');
select tests.make_member() as id \gset a_
select gen_random_uuid() as id \gset reg_
select gen_random_uuid() as id \gset m_
select gen_random_uuid() as id \gset c_
select gen_random_uuid() as id \gset p_
select gen_random_uuid() as id \gset young_
select gen_random_uuid() as id \gset other_

-- A registered upload, old: never listed.
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
values (:'reg_id', :'a_id', 'post', 'posts', :'a_id' || '/' || :'reg_id', 10, 10, 100);
select pg_temp.put('posts', :'a_id' || '/' || :'reg_id' || '/' || f, interval '3 days')
from unnest(array['thumb.jpg', 'feed.jpg', 'full.jpg']) f;
-- Old and unregistered, one per bucket.
select pg_temp.put('media', :'a_id' || '/' || :'m_id' || '/full.jpg', interval '3 days');
select pg_temp.put('claims', :'a_id' || '/' || :'c_id' || '/full.jpg', interval '3 days');
select pg_temp.put('posts', :'a_id' || '/' || :'p_id' || '/feed.jpg', interval '3 days');
-- Unregistered but young: an upload in progress.
select pg_temp.put('media', :'a_id' || '/' || :'young_id' || '/full.jpg', interval '1 hour');
-- Another bucket is never touched.
select pg_temp.put('other', :'a_id' || '/' || :'other_id' || '/full.jpg', interval '3 days');
-- Old, but not <account>/<media id>/...: listed too (0142), and counted.
select pg_temp.put('media', 'stray.jpg', interval '3 days');
select pg_temp.put('media', :'a_id' || '/notes/full.jpg', interval '3 days');

select is(
  (select array_agg(bucket || ':' || name order by bucket, name collate "C")
   from media.unregistered_uploads(100)),
  array[
    'claims:' || :'a_id' || '/' || :'c_id' || '/full.jpg',
    'media:' || :'a_id' || '/' || :'m_id' || '/full.jpg',
    'media:' || :'a_id' || '/notes/full.jpg',
    'media:stray.jpg',
    'posts:' || :'a_id' || '/' || :'p_id' || '/feed.jpg'],
  'old unregistered uploads are listed, whatever their shape, and nothing else');
select is((select count(*)::int from media.unregistered_uploads(2)), 2, 'the limit bounds the list');
select is((select count(*)::int from media.unregistered_uploads(null)), 5, 'no limit means the default');
select is(media.unrecognised_uploads(), 2, 'old objects of another shape are counted');

insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
values (:'m_id', :'a_id', 'avatar', 'media', :'a_id' || '/' || :'m_id', 10, 10, 100);
select is((select count(*)::int from media.unregistered_uploads(100)), 4,
  'registering an upload takes it off the list');
update storage.objects set created_at = now() - interval '3 days'
where name like '%/' || :'young_id' || '/%';
select is((select count(*)::int from media.unregistered_uploads(100)), 5,
  'an upload older than the grace period is listed');

select is(
  (select count(*)::int from api.media_unregistered_uploads(100)), 5,
  'the api function returns the same list');
select is(api.media_unrecognised_uploads(), 2, 'and the same count');

-- A registered folder keeps every file under it, however deep.
select gen_random_uuid() as id \gset deep_
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
values (:'deep_id', :'a_id', 'post', 'posts', :'a_id' || '/' || :'deep_id', 10, 10, 100);
select pg_temp.put('posts', :'a_id' || '/' || :'deep_id' || '/' || f, interval '3 days')
from unnest(array['sub/deep/x.jpg', 'extra.bin']) f;
select is((select count(*)::int from media.unregistered_uploads(500) where name like '%/' || :'deep_id' || '/%'), 0,
  'extra and nested files of a registered folder are not listed');

-- The same folder in another bucket than its row is unregistered.
select pg_temp.put('claims', :'a_id' || '/' || :'deep_id' || '/full.jpg', interval '3 days');
select is((select array_agg(bucket) from media.unregistered_uploads(500) where name like '%/' || :'deep_id' || '/%'),
  array['claims'], 'a folder registered in another bucket is listed');

-- Upper-case names are another shape: no record can match them.
select pg_temp.put('media', upper(:'a_id') || '/' || upper(:'m_id') || '/full.jpg', interval '3 days');
select is((select count(*)::int from media.unregistered_uploads(500) where name like upper(:'a_id') || '/%'), 1, 'upper-case names are listed');
select is(media.unrecognised_uploads(), 3, 'and they are counted');

select ok(not has_function_privilege('anon', 'api.media_unregistered_uploads(integer)', 'execute')
  and not has_function_privilege('authenticated', 'api.media_unregistered_uploads(integer)', 'execute')
  and has_function_privilege('service_role', 'api.media_unregistered_uploads(integer)', 'execute'),
  'only the server calls the api list');
select ok(not has_function_privilege('anon', 'media.unregistered_uploads(integer)', 'execute')
  and not has_function_privilege('authenticated', 'media.unregistered_uploads(integer)', 'execute')
  and not has_function_privilege('anon', 'media.unrecognised_uploads()', 'execute')
  and not has_function_privilege('anon', 'api.media_unrecognised_uploads()', 'execute')
  and not has_function_privilege('authenticated', 'media.unrecognised_uploads()', 'execute')
  and not has_function_privilege('authenticated', 'api.media_unrecognised_uploads()', 'execute'),
  'visitors and members cannot call any of them');
select ok(has_function_privilege('service_role', 'media.unregistered_uploads(integer)', 'execute')
  and has_function_privilege('service_role', 'api.media_unrecognised_uploads()', 'execute'),
  'the server can');

select * from finish();
rollback;

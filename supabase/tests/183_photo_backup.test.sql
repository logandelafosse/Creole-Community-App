-- 0156: which photos get a copy outside Supabase, and when a copy goes.
begin;
select plan(35);

create function pg_temp.put(bucket text, name text, age interval default '2 days') returns void
language sql as $$
  insert into storage.objects (bucket_id, name, created_at) values (bucket, name, now() - age)
$$;
create function pg_temp.photo(owner uuid, id uuid, purpose text, bucket text) returns void
language sql as $$
  insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes, created_at)
  values (id, owner, purpose, bucket, owner || '/' || id, 10, 10, 100, now() - interval '2 days');
  select pg_temp.put(bucket, owner || '/' || id || '/' || f)
  from unnest(case when purpose in ('claim', 'feedback') then array['full.jpg']
                   else array['thumb.jpg', 'feed.jpg'] end) f;
$$;
create function pg_temp.names(q text) returns text[]
language plpgsql as $$
declare a text[];
begin
  execute format('select array_agg(x.bucket || ''/'' || x.name order by x.bucket, x.name collate "C") from %s x', q) into a;
  return coalesce(a, '{}');
end $$;

select tests.make_member() as id \gset a_
select gen_random_uuid() as id \gset avatar_
select gen_random_uuid() as id \gset post_
select gen_random_uuid() as id \gset claim_
select gen_random_uuid() as id \gset shot_
select gen_random_uuid() as id \gset loose_
select pg_temp.photo(:'a_id', :'avatar_id', 'avatar', 'media');
select pg_temp.photo(:'a_id', :'post_id', 'post', 'posts');
select pg_temp.photo(:'a_id', :'claim_id', 'claim', 'claims');
select pg_temp.photo(:'a_id', :'shot_id', 'feedback', 'feedback');
select pg_temp.put('posts', :'a_id' || '/' || :'loose_id' || '/feed.jpg');
select format('media/%s/%s/', :'a_id', :'avatar_id') as at \gset avatar_
select format('posts/%s/%s/', :'a_id', :'post_id') as at \gset post_

-- Which files --------------------------------------------------------------------------------

create function pg_temp.state() returns text language sql as $$
  select concat_ws(' ', s.copies, s.overdue, s.stale, s.missing, s.lost, s.unchecked)
  from media.backup_state() s
$$;
-- copies, overdue, stale, missing, lost, unchecked
select is(pg_temp.state(), '0 4 0 0 0 0',
  'photos over a day old without a copy are overdue');
select is(pg_temp.names($$media.backup_claim('b1')$$),
  array[:'avatar_at' || 'feed.jpg', :'avatar_at' || 'thumb.jpg',
        :'post_at' || 'feed.jpg', :'post_at' || 'thumb.jpg'],
  'profile and post photos are copied; claim proof, screenshots and loose uploads are not');
select is((select count(*)::int from media.backups), 4, 'each is noted before it is sent');
select is(pg_temp.names($$media.backup_claim('b1', 1)$$), array[(
  select b.bucket || '/' || b.name from media.backups b order by b.noted_at, b.name limit 1)],
  'the limit bounds the list');
select is(cardinality(pg_temp.names($$media.backup_claim('b1')$$)), 4,
  'what was listed and never copied is listed again');
select is(media.backup_copied((select jsonb_agg(jsonb_build_object('bucket', b.bucket, 'name', b.name))
                               from media.backups b)), 4, 'four are copied');
select is(pg_temp.names($$media.backup_claim('b1')$$), '{}'::text[], 'a photo is copied once');
select is(pg_temp.state(), '4 0 0 0 0 4', 'nothing is late or gone');
select ok(media.backup_store_ok('b1') and not media.backup_store_ok('b2'),
  'a key for another bucket is refused while there are copies');

select gen_random_uuid() as id \gset new_
select pg_temp.photo(:'a_id', :'new_id', 'post', 'posts');
update media.media set created_at = now() where media_id = :'new_id';
select is(pg_temp.state(), '4 0 0 0 0 4',
  'a photo registered today is not overdue, however long ago it was uploaded');
select is(cardinality(pg_temp.names($$media.backup_claim('b1')$$)), 2, 'and it is copied');
select is(media.backup_copied(jsonb_build_array(jsonb_build_object('bucket', 'media', 'name',
  :'a_id' || '/' || :'new_id' || '/feed.jpg'))), 0, 'a name in the other bucket is not the same file');

-- A photo lost from Storage while the app still uses it -----------------------------------------

delete from storage.objects where name like '%/' || :'avatar_id' || '/%';
select is(pg_temp.state(), '6 0 0 2 0 4', 'a photo with a copy and no file is missing');
select is(pg_temp.names('media.backup_unchecked()'),
  array[:'avatar_at' || 'feed.jpg', :'avatar_at' || 'thumb.jpg',
        :'post_at' || 'feed.jpg', :'post_at' || 'thumb.jpg'],
  'a restore looks at every photo with a copy, not only those the list has lost');
select is(media.backup_copied(jsonb_build_array(jsonb_build_object('bucket', 'media', 'name',
  :'a_id' || '/' || :'avatar_id' || '/feed.jpg')), true), 1, 'one is there again');
select is((select unchecked from media.backup_state()), 3, 'three are left to look at');
select media.backup_claim('b1');
update media.backups set noted_at = now() - interval '99 days', copied_at = now() - interval '99 days';
select is(pg_temp.names('media.backup_expired()'), '{}'::text[],
  'its copy never expires while the app has a record of it');

-- A photo the app no longer has ------------------------------------------------------------------

delete from media.media where media_id = :'post_id';
delete from storage.objects where name like '%/' || :'post_id' || '/%';
select media.backup_claim('b1');
select is((select array_agg(distinct b.gone_at is not null) from media.backups b where b.path like '%' || :'post_id'),
  array[true], 'its copies are marked');
select is((select missing from media.backup_state()), 2, 'it is not missing: nobody expects it');
select is(pg_temp.names('media.backup_expired()'), '{}'::text[], 'its copies stay for a while');
select is(pg_temp.names('media.backup_unchecked()') && array[:'post_at' || 'feed.jpg'], false,
  'and a restore leaves it out');
update media.backups set gone_at = now() - interval '13 days' where gone_at is not null;
select media.backup_claim('b1');
select is((select max(now() - gone_at) from media.backups), interval '13 days', 'the mark keeps its day');
select is(pg_temp.names('media.backup_expired()'), '{}'::text[], 'thirteen days is within the fourteen');
update media.backups set gone_at = now() - interval '15 days' where gone_at is not null;
select is(pg_temp.names('media.backup_expired()'),
  array[:'post_at' || 'feed.jpg', :'post_at' || 'thumb.jpg'], 'after fourteen days they are listed');
select is((select stale from media.backup_state()), 0, 'a day late is not yet a failure');
update media.backups set gone_at = now() - interval '18 days' where gone_at is not null;
select is((select stale from media.backup_state()), 2, 'four days late is');

update kernel.config set value = '0' where key = 'media.backup_keep_days';
update media.backups set gone_at = now() - interval '7 days' where gone_at is not null;
select is(pg_temp.names('media.backup_expired()'), '{}'::text[],
  'never sooner than a week, which a restored database may go back');
update media.backups set gone_at = now() - interval '9 days' where gone_at is not null;

-- A record that comes back (a restored database) clears the mark.
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
values (:'post_id', :'a_id', 'post', 'posts', :'a_id' || '/' || :'post_id', 10, 10, 100);
select is(pg_temp.names('media.backup_expired()'), '{}'::text[], 'a photo that is back is never listed');
select media.backup_claim('b1');
select is((select count(*)::int from media.backups where gone_at is not null), 0, 'and its mark is cleared');
delete from media.media where media_id = :'post_id';
select media.backup_claim('b1');

select is(media.backup_forget((select jsonb_agg(jsonb_build_object('bucket', b.bucket, 'name', b.name))
                               from media.backups b)), 2,
  'only what is gone is forgotten, whatever is asked');

-- A photo lost before its first copy ---------------------------------------------------------------

select gen_random_uuid() as id \gset early_
select pg_temp.photo(:'a_id', :'early_id', 'post', 'posts');
select media.backup_claim('b1');
delete from storage.objects where name like '%/' || :'early_id' || '/%';
select is((select lost from media.backup_state()), 1, 'a photo with no file and no copy is lost');
update media.media set created_at = now() - interval '9 days' where media_id = :'early_id';
select is((select lost from media.backup_state()), 0,
  'and is left out after a week: nothing can bring it back');

-- Who may call --------------------------------------------------------------------------------------

select is(
  (select count(*)::int from pg_proc p join pg_namespace s on s.oid = p.pronamespace,
     unnest(array['anon', 'authenticated']) r
   where (s.nspname = 'api' and p.proname like 'photo\_backup\_%'
          or s.nspname = 'media' and p.proname like 'backup\_%')
     and has_function_privilege(r, p.oid, 'execute')), 0, 'no visitor or member may run any of it');
select ok(not has_table_privilege('authenticated', 'media.backups', 'select')
  and not has_table_privilege('anon', 'media.backups', 'select'), 'or read the list');
select tests.set_service();
select lives_ok($$
  select * from api.photo_backup_claim('b1'); select api.photo_backup_copied('[]');
  select * from api.photo_backup_expired(); select api.photo_backup_forget('[]');
  select * from api.photo_backup_unchecked(); select api.photo_backup_copied('[]', true);
  select * from api.photo_backup_state(); select api.photo_backup_store_ok('b1') $$,
  'the server runs all of it');
select tests.reset_role();

select * from finish();
rollback;

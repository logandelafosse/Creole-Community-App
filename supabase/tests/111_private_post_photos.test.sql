-- #169 part 2: post photos live in the private `posts` bucket, and a member reads a
-- photo there only when they could see a post that holds it (content.visible_to),
-- or when it is in their own folder. The photos in a moderation case are in 141.
begin;
select plan(33);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  if account is null then perform tests.set_anon(); else perform tests.set_member(account); end if;
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- Puts the three files of one upload in Storage, as the Storage service would.
create function pg_temp.upload(account uuid, media_id uuid, bucket text) returns void
language plpgsql as $$
declare
  f text;
begin
  foreach f in array array['thumb.jpg', 'feed.jpg', 'full.jpg'] loop
    insert into storage.objects (bucket_id, name)
    values (bucket, account::text || '/' || media_id::text || '/' || f);
  end loop;
end $$;

-- How many of the three files of one upload the account can read.
create function pg_temp.reads(account uuid, owner uuid, media_id uuid, bucket text default 'posts')
returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select count(*)::text from storage.objects where bucket_id = %L and name like %L',
    bucket, owner::text || '/' || media_id::text || '/%'))
$$;

create function pg_temp.post(author uuid, grp uuid, photo uuid, post_state text default 'published')
returns uuid language sql as $$
  insert into content.posts (author_actor_id, account_id, group_id, photo_media_ids,
                             content_language, state, deleted_at)
  values (actors.actor_of(author), author, grp, array[photo], 'en', post_state,
          case when post_state = 'deleted' then now() end)
  returning post_id
$$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset x_
select tests.make_member() as id \gset blk_
select tests.make_member() as id \gset mod_
select tests.make_member() as id \gset sus_
select tests.make_member() as id \gset del_acct_
insert into identity.roles (account_id, role) values (:'mod_id', 'moderator');
insert into graph.blocks (blocker_actor_id, blocked_actor_id)
values (actors.actor_of(:'a_id'), actors.actor_of(:'blk_id'));

insert into groups.groups (name, visibility, join_policy)
values ('Night Owls', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.memberships (group_id, actor_id, role)
values (:'priv_id', actors.actor_of(:'a_id'), 'owner'), (:'priv_id', actors.actor_of(:'m_id'), 'member');

select gen_random_uuid() as id \gset pub_
select gen_random_uuid() as id \gset grp_
select gen_random_uuid() as id \gset held_
select gen_random_uuid() as id \gset hid_
select gen_random_uuid() as id \gset del_
select gen_random_uuid() as id \gset free_
select gen_random_uuid() as id \gset avatar_
select pg_temp.upload(:'a_id', m, 'posts') from unnest(array[:'pub_id', :'grp_id', :'held_id',
  :'hid_id', :'del_id', :'free_id']::uuid[]) m;
select pg_temp.upload(:'a_id', :'avatar_id', 'media');
select gen_random_uuid() as id \gset susphoto_
select gen_random_uuid() as id \gset delphoto_
select pg_temp.upload(:'sus_id', :'susphoto_id', 'posts');
select pg_temp.upload(:'del_acct_id', :'delphoto_id', 'posts');
select identity.advance(:'sus_id', 'suspend');
select identity.advance(:'del_acct_id', 'request_deletion');
-- Names no upload would make: one path segment, and a second segment that is no UUID.
insert into storage.objects (bucket_id, name) values
  ('posts', :'a_id' || '/' || :'pub_id'),
  ('posts', :'a_id' || '/not-a-uuid/feed.jpg');

select pg_temp.post(:'a_id', null, :'pub_id');
select pg_temp.post(:'a_id', :'priv_id', :'grp_id');
select pg_temp.post(:'a_id', null, :'held_id', 'held');
select pg_temp.post(:'a_id', null, :'hid_id') as id \gset hidpost_
select pg_temp.post(:'a_id', null, :'del_id', 'deleted');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'hidpost_id');

-- The bucket.
select is(
  (select public::text from storage.buckets where id = 'posts'), 'false',
  'the posts bucket is private');
select is(
  (select public::text from storage.buckets where id = 'media'), 'true',
  'the media bucket (avatars, group photos) stays public');

-- A post a member can see.
select is(pg_temp.reads(:'m_id', :'a_id', :'pub_id'), '3', 'a member reads the photo of a public post');
select is(pg_temp.reads(:'x_id', :'a_id', :'pub_id'), '3', 'so does any other member');
select is(pg_temp.reads(:'blk_id', :'a_id', :'pub_id'), '0', 'but not someone the author blocked');
select is(pg_temp.reads(null, :'a_id', :'pub_id'), '0', 'and a visitor reads nothing');

-- A private group.
select is(pg_temp.reads(:'m_id', :'a_id', :'grp_id'), '3', 'a group member reads a private-group photo');
select is(pg_temp.reads(:'x_id', :'a_id', :'grp_id'), '0', 'a non-member does not');
select is(pg_temp.reads(:'mod_id', :'a_id', :'grp_id'), '0', 'and a moderator outside the group does not');

-- Held, hidden and deleted posts: whatever visible_to says.
select is(pg_temp.reads(:'x_id', :'a_id', :'held_id'), '0', 'nobody else reads a held post''s photo');
select is(pg_temp.reads(:'mod_id', :'a_id', :'held_id'), '3', 'but a moderator, through the case the hold opened (0112)');
select is(pg_temp.reads(:'x_id', :'a_id', :'hid_id'), '0', 'nobody else reads a hidden post''s photo');
select is(pg_temp.reads(:'mod_id', :'a_id', :'hid_id'), '0', 'not even a moderator');
select is(pg_temp.reads(:'x_id', :'a_id', :'del_id'), '0', 'nobody else reads a deleted post''s photo');

-- The uploader.
select is(pg_temp.reads(:'a_id', :'a_id', :'free_id'), '3', 'the uploader reads their photo before it is in a post');
select is(pg_temp.reads(:'m_id', :'a_id', :'free_id'), '0', 'another member does not');
select is(pg_temp.reads(:'a_id', :'a_id', :'held_id'), '3', 'the uploader reads their own held post''s photo');

-- Other buckets are unaffected.
select is(pg_temp.reads(:'a_id', :'a_id', :'avatar_id', 'media'), '3', 'an avatar in media is still read from its own folder');

-- Members who cannot take part read nothing in posts, not even their own folder.
select is(pg_temp.reads(:'sus_id', :'sus_id', :'susphoto_id'), '0', 'a suspended member cannot read their own posts folder');
select is(pg_temp.reads(:'sus_id', :'a_id', :'pub_id'), '0', 'nor a visible post''s photo');
select is(pg_temp.reads(:'del_acct_id', :'del_acct_id', :'delphoto_id'), '0', 'a member pending deletion cannot read their own posts folder');
select is(pg_temp.reads(:'del_acct_id', :'a_id', :'pub_id'), '0', 'nor a visible post''s photo');

-- Crafted object names match no post.
select is(pg_temp.as_account(:'x_id', format(
  'select count(*)::text from storage.objects where bucket_id = ''posts'' and name = %L',
  :'a_id' || '/' || :'pub_id')), '0', 'a name with one path segment is refused to another member');
select is(pg_temp.as_account(:'x_id', format(
  'select count(*)::text from storage.objects where bucket_id = ''posts'' and name = %L',
  :'a_id' || '/not-a-uuid/feed.jpg')), '0', 'a name whose second segment is no UUID is refused too');

-- Cost: reading a photo looks at the few posts that hold it, never at all 3,000.
insert into content.posts (author_actor_id, account_id, photo_media_ids, content_language)
select actors.actor_of(:'a_id'), :'a_id', array[gen_random_uuid()], 'en' from generate_series(1, 3000);
analyze content.posts;
select pg_stat_get_xact_tuples_fetched('content.posts'::regclass) as before,
       pg_stat_get_xact_numscans('content.posts'::regclass) as scans_before \gset
select pg_temp.reads(:'x_id', :'a_id', :'pub_id') as seen \gset _
select is(
  pg_stat_get_xact_tuples_fetched('content.posts'::regclass) - :before < 100, true,
  'reading one photo fetches a few posts, not every post');
select is(
  pg_stat_get_xact_numscans('content.posts'::regclass) - :scans_before, 0::bigint,
  'and makes no sequential scan of posts');
select ok(
  not has_function_privilege('anon', 'content.post_photo_visible(uuid)', 'execute'),
  'a visitor cannot call the post photo check');

-- Uploading and registering.
select matches(pg_temp.as_account(:'x_id', format(
  'insert into storage.objects (bucket_id, name) values (%L, %L) returning name',
  'posts', :'a_id' || '/' || gen_random_uuid() || '/feed.jpg')),
  'row-level security', 'nobody uploads into another member''s folder in posts');
select is(pg_temp.as_account(:'a_id', format(
  'insert into storage.objects (bucket_id, name) values (%L, %L) returning split_part(name, ''/'', 3)',
  'posts', :'a_id' || '/' || gen_random_uuid() || '/feed.jpg')),
  'feed.jpg', 'a member uploads into their own folder');
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''post'', 640, 480, 5000)::text', :'free_id')),
  :'free_id', 'a post photo registers from the posts bucket');
select is(
  (select bucket from media.media where media_id = :'free_id'), 'posts', 'and is stored in it');
-- The path matches (<owner>/<media id>), so only the purpose-and-bucket check can refuse it.
select gen_random_uuid() as id \gset bad_
select throws_ok(
  format('insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
          values (%L, %L, ''post'', ''media'', %L, 1, 1, 1)',
         :'bad_id', :'a_id', :'a_id' || '/' || :'bad_id'),
  '23514',
  'new row for relation "media" violates check constraint "media_purpose_bucket_check"',
  'a post photo can no longer be recorded in the public bucket');
select is(
  (select count(*)::integer from pg_policies
   where schemaname = 'storage' and tablename = 'objects' and policyname like 'kv\_%'),
  6, 'Storage has the upload and read policies: post photos, screenshots (0081), photos in a case (0112)');

select * from finish();
rollback;

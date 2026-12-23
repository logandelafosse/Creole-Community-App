-- #169 follow-up: photos of a post its author deleted become orphans after the grace
-- period, unless moderation evidence snapshots the post or another row still uses them.
begin;
select plan(15);

select tests.make_member() as id \gset a_

create function pg_temp.photo() returns uuid language plpgsql as $$
declare
  mid uuid := gen_random_uuid();
begin
  insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes, created_at)
  values (mid, current_setting('t.acct')::uuid, 'post', 'posts',
          current_setting('t.acct') || '/' || mid, 10, 10, 100, now() - interval '3 days');
  return mid;
end $$;
select set_config('t.acct', :'a_id', false);

create function pg_temp.post(photo uuid, post_state text) returns uuid language sql as $$
  insert into content.posts (author_actor_id, account_id, photo_media_ids, content_language,
                             state, deleted_at)
  values (actors.actor_of(current_setting('t.acct')::uuid), current_setting('t.acct')::uuid,
          array[photo], 'en', post_state, case when post_state = 'deleted' then now() end)
  returning post_id
$$;

create function pg_temp.orphan(mid uuid) returns boolean language sql as $$
  select exists (select from media.orphans(500) o where o.media_id = mid)
$$;

select pg_temp.photo() as id \gset del_
select pg_temp.photo() as id \gset pub_
select pg_temp.photo() as id \gset held_
select pg_temp.photo() as id \gset ev_
select pg_temp.photo() as id \gset shared_
select pg_temp.photo() as id \gset young_

select pg_temp.post(:'del_id', 'deleted');
select pg_temp.post(:'pub_id', 'published');
select pg_temp.post(:'held_id', 'held');
select pg_temp.post(:'shared_id', 'deleted');
select pg_temp.post(:'shared_id', 'published');
select pg_temp.post(:'ev_id', 'published') as id \gset evpost_
select pg_temp.post(:'young_id', 'deleted');
update media.media set created_at = now() where media_id = :'young_id';

select ok(pg_temp.orphan(:'del_id'), 'the photo of a deleted post is an orphan');
select ok(not pg_temp.orphan(:'pub_id'), 'a published post keeps its photo');
select ok(not pg_temp.orphan(:'held_id'), 'a held post keeps its photo');
select ok(not pg_temp.orphan(:'shared_id'), 'a photo another post still uses is kept');
select ok(not pg_temp.orphan(:'young_id'), 'the grace period still applies');

insert into moderation.cases (subject_type, subject_id, scope_kind)
select 'post', :'evpost_id', k from (select kind as k from moderation.scopes limit 1) s;
insert into moderation.evidence (case_id, snapshot)
select case_id, content.post_snapshot(:'evpost_id') from moderation.cases where subject_id = :'evpost_id';
select ok(not pg_temp.orphan(:'ev_id'), 'a published reported post keeps its photo');
update content.posts set state = 'deleted', deleted_at = now() where post_id = :'evpost_id';
select ok(not pg_temp.orphan(:'ev_id'), 'a deleted post that evidence snapshots keeps its photo');
delete from moderation.evidence;
select ok(pg_temp.orphan(:'ev_id'), 'once the evidence is gone the photo is an orphan');

-- A reported comment on a deleted post keeps that post's photos (the snapshot carries post_id).
select pg_temp.photo() as id \gset cm_
select pg_temp.post(:'cm_id', 'published') as id \gset cmpost_
insert into content.comments (post_id, author_actor_id, account_id, text)
select :'cmpost_id', actors.actor_of(:'a_id'), :'a_id', 'hello' returning comment_id as id \gset cmt_
insert into moderation.cases (subject_type, subject_id, scope_kind)
select 'comment', :'cmt_id', k from (select kind as k from moderation.scopes limit 1) s;
insert into moderation.evidence (case_id, snapshot)
select case_id, content.comment_snapshot(:'cmt_id') from moderation.cases where subject_id = :'cmt_id';
update content.posts set state = 'deleted', deleted_at = now() where post_id = :'cmpost_id';
select ok(not pg_temp.orphan(:'cm_id'),
  'a reported comment on a deleted post keeps the post''s photos');

-- The cleanup runs as service_role: the view must be readable by it, or the posts referrer
-- drops out of media.orphans' join and every live photo looks unused.
set local role service_role;
select ok(not exists (select from media.orphans(500) o where o.media_id = :'pub_id'),
  'service_role: media.orphans keeps a published post''s photo');
select ok(exists (select from media.orphans(500) o where o.media_id = :'del_id'),
  'service_role: media.orphans lists a deleted post''s photo');
select ok(not exists (select from api.media_orphans(500) o where o.media_id = :'pub_id'),
  'service_role: api.media_orphans keeps a published post''s photo');
select ok(exists (select from api.media_orphans(500) o where o.media_id = :'del_id'),
  'service_role: api.media_orphans lists a deleted post''s photo');
reset role;

-- media.purge_account still empties live posts through the view.
select tests.make_member() as id \gset b_
select set_config('t.acct', :'b_id', false);
select pg_temp.photo() as id \gset bp_
select pg_temp.post(:'bp_id', 'published') as id \gset bpost_
update content.posts set text = 'caption' where post_id = :'bpost_id';
select media.purge_account(:'b_id'::uuid);
select is((select photo_media_ids from content.posts where post_id = :'bpost_id'), '{}'::uuid[],
  'purge_account strips a purged account''s photo from its live post');
select ok(not exists (select from media.media where media_id = :'bp_id'),
  'purge_account removes the purged account''s media row');

select * from finish();
rollback;

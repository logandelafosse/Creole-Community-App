-- 0112: whoever may open a case can open the photos its evidence names, nobody else can
-- because of it, and an open case keeps its photos from being cleaned up.
begin;
select plan(47);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  if account is null then perform tests.set_anon(); else perform tests.set_member(account); end if;
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;

-- A registered photo of one account with its two files in Storage, three days old.
create function pg_temp.photo(account uuid, purpose text) returns uuid language plpgsql as $$
declare
  id uuid := gen_random_uuid();
  bucket text := case purpose when 'post' then 'posts' else 'media' end;
begin
  insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height,
                           bytes, created_at)
  values (id, account, purpose, bucket, account || '/' || id, 10, 10, 100, now() - interval '3 days');
  insert into storage.objects (bucket_id, name)
  values (bucket, account || '/' || id || '/thumb.jpg'), (bucket, account || '/' || id || '/feed.jpg');
  return id;
end $$;

-- How many of a photo's two files an account can read.
create function pg_temp.reads(account uuid, photo uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select count(*)::text from storage.objects where bucket_id = ''posts'' and name like %L',
    '%/' || photo || '/%')) $$;
create function pg_temp.post(account uuid, grp uuid, photo uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
       text => ''a post'', photo_ids => array[%L]::uuid[], "group" => %L)',
    actors.actor_of(account), photo, grp)) $$;
create function pg_temp.report(account uuid, type text, id uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.report(%L, %L, ''sexual'')) x', type, id)) $$;
create function pg_temp.case_of(id uuid) returns uuid language sql as $$
  select case_id from moderation.cases where subject_id = id order by opened_at desc limit 1 $$;
create function pg_temp.act(account uuid, id uuid, action text) returns text language sql as $$
  select case when pg_temp.as_account(account, format('select api.act(%L, %L, ''A note'')::text',
    jsonb_build_object('case_id', pg_temp.case_of(id)), action)) ~ '^\d+$' then 'ok' else 'no' end $$;
create function pg_temp.orphan(photo uuid) returns boolean language sql as $$
  select exists (select from api.media_orphans(500) o where o.media_id = photo) $$;

-- a writes; m is with a in a private group whose organizer is o; o2 organizes another
-- group; x is any member; mod, ad, former (was a moderator) and susp (suspended) are not in
-- the group.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset o2_
select tests.make_member() as id \gset x_
select tests.make_member() as id \gset mod_
select tests.make_member() as id \gset ad_
select tests.make_member() as id \gset former_
select tests.make_member() as id \gset susp_
insert into identity.roles (account_id, role) values
  (:'mod_id', 'moderator'), (:'ad_id', 'admin'), (:'former_id', 'moderator'), (:'susp_id', 'moderator');
insert into groups.groups (name, visibility, join_policy)
values ('Night Owls', 'private', 'approval') returning group_id as id \gset g_
insert into groups.groups (name, visibility, join_policy)
values ('Porch', 'private', 'approval') returning group_id as id \gset g2_
insert into groups.memberships (group_id, actor_id, role) values
  (:'g_id', actors.actor_of(:'o_id'), 'organizer'),
  (:'g_id', actors.actor_of(:'a_id'), 'member'),
  (:'g_id', actors.actor_of(:'m_id'), 'member'),
  (:'g2_id', actors.actor_of(:'o2_id'), 'organizer');

select pg_temp.photo(:'a_id', 'post') as id \gset pub_
select pg_temp.photo(:'a_id', 'post') as id \gset grp_
select pg_temp.photo(:'a_id', 'post') as id \gset quiet_
select pg_temp.photo(:'a_id', 'post') as id \gset held_
select pg_temp.photo(:'a_id', 'post') as id \gset loose_
select pg_temp.post(:'a_id', null, :'pub_id') as id \gset pubpost_
select pg_temp.post(:'a_id', :'g_id', :'grp_id') as id \gset grppost_
select pg_temp.post(:'a_id', :'g_id', :'quiet_id') as id \gset quietpost_

-- A private group's post --------------------------------------------------------------

select is(pg_temp.reads(:'mod_id', :'grp_id'), '0',
  'without a case, a moderator outside the group reads nothing');
select is(pg_temp.report(:'m_id', 'post', :'grppost_id'), 'ok', 'fixture: a member reports the post');
select is(pg_temp.reads(:'mod_id', :'grp_id'), '2', 'now a moderator reads its photo');
select is(pg_temp.reads(:'ad_id', :'grp_id'), '2', 'and an admin');
select is(pg_temp.reads(:'o_id', :'grp_id'), '2', 'and the group''s organizer');
select is(pg_temp.reads(:'m_id', :'grp_id'), '2', 'a member of the group still does');
select is(pg_temp.reads(:'a_id', :'grp_id'), '2', 'and its author');
select is(pg_temp.reads(:'o2_id', :'grp_id'), '0', 'an organizer of another group does not');
select is(pg_temp.reads(:'x_id', :'grp_id'), '0', 'nor any other member');
select is(pg_temp.reads(null, :'grp_id'), '0', 'nor a visitor');
select is(pg_temp.reads(:'mod_id', :'quiet_id'), '0',
  'a photo no case names stays closed to a moderator, in the same group');
select is(pg_temp.reads(:'mod_id', :'loose_id'), '0', 'and so does an upload no post has');

-- Who may open the case, now ------------------------------------------------------------

select is(pg_temp.reads(:'former_id', :'grp_id'), '2', 'fixture: another moderator reads it');
delete from identity.roles where account_id = :'former_id';
select is(pg_temp.reads(:'former_id', :'grp_id'), '0', 'not once they are no longer a moderator');
select is(pg_temp.reads(:'susp_id', :'grp_id'), '2', 'fixture: so does a fourth');
select identity.suspend(:'susp_id');
select is(pg_temp.reads(:'susp_id', :'grp_id'), '0', 'not while they are suspended');
insert into identity.roles (account_id, role) values (:'a_id', 'moderator');
select is(
  (select moderation.may_open_case(:'a_id', c) from moderation.cases c
   where c.case_id = pg_temp.case_of(:'grppost_id')),
  false, 'a moderator may not open a case about their own post');
delete from identity.roles where account_id = :'a_id';

-- A held post in a group: its author alone sees it ------------------------------------------

insert into moderation.sanctions (account_id, kind) values (:'a_id', 'warning');
select pg_temp.post(:'a_id', :'g_id', :'held_id') as id \gset heldpost_
select is((select state from content.posts where post_id = :'heldpost_id'), 'held', 'fixture: a held post');
select is(pg_temp.reads(:'m_id', :'held_id'), '0', 'a member of the group does not read its photo');
select is(pg_temp.reads(:'o_id', :'held_id'), '2', 'the group''s organizer does');
select is(pg_temp.reads(:'mod_id', :'held_id'), '2', 'and a moderator');
select is(pg_temp.reads(:'o2_id', :'held_id'), '0', 'and no other organizer');
update groups.memberships set role = 'member'
where group_id = :'g_id' and actor_id = actors.actor_of(:'o_id');
select is(pg_temp.reads(:'o_id', :'held_id'), '0', 'nor one who no longer organizes the group');
update groups.memberships set role = 'organizer'
where group_id = :'g_id' and actor_id = actors.actor_of(:'o_id');

-- A hidden post: its case is closed, and can be reopened or its post restored ---------------

select pg_temp.report(:'x_id', 'post', :'pubpost_id') as done \gset
select is(pg_temp.act(:'mod_id', :'pubpost_id', 'hide'), 'ok', 'fixture: a moderator hides a post');
select is(pg_temp.reads(:'mod_id', :'pub_id'), '2', 'they still read its photo');
select is(pg_temp.reads(:'ad_id', :'pub_id'), '2', 'and so does an admin');
select is(pg_temp.reads(:'o_id', :'pub_id'), '0', 'an organizer of some group does not');
select is(pg_temp.reads(:'x_id', :'pub_id'), '0', 'nor the member who reported it');

-- Evidence that is gone ----------------------------------------------------------------------

update moderation.evidence set tombstoned_at = now() - interval '2 years'
where case_id = pg_temp.case_of(:'pubpost_id');
select moderation.expire_evidence() as gone \gset
select is(pg_temp.reads(:'mod_id', :'pub_id'), '0', 'once the evidence has expired, a moderator reads nothing');

-- Reading only ---------------------------------------------------------------------------------

select is(
  pg_temp.as_account(:'mod_id', format(
    'with d as (delete from storage.objects where name like %L returning 1) select count(*)::text from d',
    '%/' || :'grp_id' || '/%')) in ('0', 'permission denied for table objects'), true,
  'a moderator cannot delete the photo');
select is((select count(*)::integer from storage.objects where name like '%/' || :'grp_id' || '/%'), 2,
  'and it is still there');
select ok(
  not has_function_privilege('anon', 'moderation.may_see_case_photo(uuid)', 'execute'),
  'a visitor cannot ask about a photo');
select ok(
  not has_table_privilege('authenticated', 'moderation.open_case_photos', 'select')
  and not has_table_privilege('anon', 'moderation.open_case_photos', 'select'),
  'members cannot read which photos are in cases');
select is(pg_temp.as_account(:'mod_id', format(
  'select count(*)::text from storage.objects where bucket_id = ''claims'' and moderation.may_see_case_photo(%L)',
  :'grp_id')), '0', 'other buckets keep their own rules');

-- A comment's case names no photo --------------------------------------------------------------

select pg_temp.as_account(:'m_id', format(
  'select comment_id::text from api.add_comment(post => %L, text => ''hello'', acting_as => %L)',
  :'quietpost_id', actors.actor_of(:'m_id'))) as id \gset cmt_
select is(pg_temp.report(:'o_id', 'comment', :'cmt_id'), 'ok', 'fixture: a comment is reported');
select is(pg_temp.reads(:'mod_id', :'quiet_id'), '0', 'the photo of the post it is under stays closed');

-- Clean-up ---------------------------------------------------------------------------------------

select actors.actor_of(:'m_id') as id \gset ma_
select pg_temp.photo(:'m_id', 'avatar') as id \gset face_
select pg_temp.photo(:'x_id', 'avatar') as id \gset xface_
update actors.member_profiles set avatar_media_id = :'face_id' where actor_id = :'ma_id';
select is(pg_temp.report(:'x_id', 'profile', :'ma_id'), 'ok', 'fixture: a profile is reported');
update actors.member_profiles set avatar_media_id = null where actor_id = :'ma_id';
select is(pg_temp.orphan(:'xface_id'), true, 'a profile photo nobody uses is cleaned up');
select is(pg_temp.orphan(:'face_id'), false, 'one an open case names is kept after its member replaced it');
select is(pg_temp.act(:'mod_id', :'ma_id', 'dismiss'), 'ok', 'fixture: a moderator decides the case');
select is(pg_temp.orphan(:'face_id'), true, 'then it is cleaned up');
select is(pg_temp.act(:'mod_id', :'ma_id', 'reopen'), 'ok', 'fixture: the case is opened again');
select is(pg_temp.orphan(:'face_id'), false, 'and a photo still there is kept again');
select is(pg_temp.orphan(:'grp_id'), false, 'the photo of a reported post is kept');

-- Erasing the account wins over the case.
select media.purge_account(:'m_id'::uuid);
select is((select count(*)::integer from media.media where media_id = :'face_id'), 0,
  'erasing the account removes its photos, also from an open case');
select is(
  (select photo_media_ids from moderation.evidence where case_id = pg_temp.case_of(:'ma_id')),
  '{}'::uuid[], 'and the case no longer counts them');

-- What the evidence says ---------------------------------------------------------------------------

select is(
  (select sum(cardinality(moderation.snapshot_photos(x)))::integer
   from unnest(array['null', '{"photo_media_ids": null}',
                     '{"photo_media_ids": ["x"], "avatar_media_id": 3}']::jsonb[]) x),
  0, 'a snapshot with no photo names none, whatever its shape');

select * from finish();
rollback;

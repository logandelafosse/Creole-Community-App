-- 0141: api.media_view lists a photo's record to the people who may see the photo.
begin;
select plan(64);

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

-- 'yes' or 'no': does the account get the photo's record?
create function pg_temp.gets(account uuid, media_id uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select case when exists (select from api.media_view where media_id = %L) then ''yes'' else ''no'' end',
    media_id))
$$;

create function pg_temp.photo(account uuid, purpose text) returns uuid
language plpgsql as $$
declare
  id uuid := gen_random_uuid();
begin
  insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
  values (id, account, purpose,
          case purpose when 'post' then 'posts' when 'claim' then 'claims'
                       when 'feedback' then 'feedback' else 'media' end,
          account::text || '/' || id::text, 10, 10, 100);
  return id;
end $$;

create function pg_temp.post(author uuid, grp uuid, photo uuid, post_state text default 'published')
returns uuid language sql as $$
  insert into content.posts (author_actor_id, account_id, group_id, photo_media_ids,
                             content_language, state, deleted_at)
  values (actors.actor_of(author), author, grp, array[photo], 'en', post_state,
          case when post_state = 'deleted' then now() end)
  returning post_id
$$;

create function pg_temp.block(blocker uuid, blocked uuid) returns void language sql as $$
  insert into graph.blocks (blocker_actor_id, blocked_actor_id)
  values (actors.actor_of(blocker), actors.actor_of(blocked))
$$;

-- a: whose photos these are; m: any member; blk: a blocked them; org: an organizer a
-- blocked; mod, adm: staff; gate: not through the sign-up steps yet.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset blk_
select tests.make_member() as id \gset org_
select tests.make_member() as id \gset mod_
select tests.make_member() as id \gset adm_
select tests.make_account() as id \gset gate_
insert into identity.roles (account_id, role) values (:'mod_id', 'moderator'), (:'adm_id', 'admin');
select pg_temp.block(:'a_id', :'blk_id'), pg_temp.block(:'a_id', :'org_id'),
       pg_temp.block(:'a_id', :'mod_id');

-- Profile photos --------------------------------------------------------------------
select pg_temp.photo(:'a_id', 'avatar') as id \gset ava_
select pg_temp.photo(:'a_id', 'avatar') as id \gset old_
insert into actors.member_profiles (actor_id, display_name, avatar_media_id)
values (actors.actor_of(:'a_id'), 'Test Member', :'ava_id')
on conflict (actor_id) do update set avatar_media_id = excluded.avatar_media_id;

select is(pg_temp.gets(:'a_id', :'ava_id'), 'yes', 'a member gets their own profile photo');
select is(pg_temp.gets(:'m_id', :'ava_id'), 'yes', 'and so does another member');
select is(pg_temp.gets(:'blk_id', :'ava_id'), 'no', 'someone they blocked does not');
select is(pg_temp.gets(:'mod_id', :'ava_id'), 'yes', 'a moderator they blocked still does');
select is(pg_temp.gets(:'gate_id', :'ava_id'), 'no', 'an account still signing up does not');
select is(pg_temp.gets(null, :'ava_id'), 'permission denied for view media_view', 'nor a visitor');
select is(pg_temp.gets(:'a_id', :'old_id'), 'yes', 'a photo not in use shows to its owner');
select is(pg_temp.gets(:'m_id', :'old_id'), 'no', 'and to nobody else');
select is(pg_temp.gets(:'adm_id', :'old_id'), 'no', 'staff included');

select is(
  pg_temp.as_account(:'blk_id', 'select count(*)::text from api.media_view'), '0',
  'the whole list holds nothing for someone with no photos to see');

-- The lists that show a member past a block.
select pg_temp.block(:'m_id', :'a_id');
select is(pg_temp.gets(:'m_id', :'ava_id'), 'yes', 'the list of people I blocked shows their photo');
select is(
  pg_temp.as_account(:'m_id', 'select avatar_media_id::text from api.my_blocked()'), :'ava_id',
  'which is where the app gets the id');
delete from graph.blocks where blocker_actor_id = actors.actor_of(:'m_id');

insert into graph.mutes (muter_actor_id, muted_actor_id)
values (actors.actor_of(:'blk_id'), actors.actor_of(:'a_id'));
select is(pg_temp.gets(:'blk_id', :'ava_id'), 'yes', 'the list of people I muted shows their photo');
delete from graph.mutes where muter_actor_id = actors.actor_of(:'blk_id');
select is(pg_temp.gets(:'blk_id', :'ava_id'), 'no', 'and only while they are on it');

insert into groups.groups (name, visibility, join_policy)
values ('Night Owls', 'private', 'approval') returning group_id as id \gset g_
insert into groups.memberships (group_id, actor_id, role)
values (:'g_id', actors.actor_of(:'org_id'), 'owner'), (:'g_id', actors.actor_of(:'blk_id'), 'member');
select is(pg_temp.gets(:'org_id', :'ava_id'), 'no',
  'an organizer they blocked does not get it while they are not in the group');
insert into groups.join_requests (group_id, actor_id)
values (:'g_id', actors.actor_of(:'a_id')) returning request_id as id \gset req_
select is(pg_temp.gets(:'org_id', :'ava_id'), 'yes', 'they do when the member asks to join');
select is(
  pg_temp.as_account(:'org_id', format('select avatar_media_id::text from api.list_join_requests(%L)', :'g_id')),
  :'ava_id', 'which is where the app gets the id');
update groups.join_requests set state = 'approved', decided_at = now() where request_id = :'req_id';
select is(pg_temp.gets(:'org_id', :'ava_id'), 'no', 'not after the request is answered');
insert into groups.memberships (group_id, actor_id) values (:'g_id', actors.actor_of(:'a_id'));
select is(pg_temp.gets(:'org_id', :'ava_id'), 'yes', 'and again once the member is in the group');
select is(pg_temp.gets(:'blk_id', :'ava_id'), 'no', 'a plain member they blocked does not get it');

select tests.make_member() as id \gset dm_
select pg_temp.block(:'a_id', :'dm_id');
select is(pg_temp.gets(:'dm_id', :'ava_id'), 'no', 'someone else they blocked does not');
insert into messaging.conversations (kind, direct_pair)
values ('direct', array[least(actors.actor_of(:'a_id'), actors.actor_of(:'dm_id')),
                        greatest(actors.actor_of(:'a_id'), actors.actor_of(:'dm_id'))])
returning conversation_id as id \gset c_
insert into messaging.participants (conversation_id, actor_id)
values (:'c_id', actors.actor_of(:'a_id')), (:'c_id', actors.actor_of(:'dm_id'));
select is(pg_temp.gets(:'dm_id', :'ava_id'), 'yes',
  'a direct conversation still shows the other person''s photo');
select is(pg_temp.gets(:'blk_id', :'ava_id'), 'no', 'to the two people in it');
update messaging.participants set left_at = now()
where conversation_id = :'c_id' and actor_id = actors.actor_of(:'dm_id');
select is(pg_temp.gets(:'dm_id', :'ava_id'), 'no', 'and not once they have left it');
update messaging.participants set left_at = null where conversation_id = :'c_id';
insert into messaging.conversations (kind, title) values ('group_chat', 'Night Owls')
returning conversation_id as id \gset gc_
insert into messaging.participants (conversation_id, actor_id)
values (:'gc_id', actors.actor_of(:'a_id')), (:'gc_id', actors.actor_of(:'blk_id'));
select is(pg_temp.gets(:'blk_id', :'ava_id'), 'no', 'a group chat with them does not show it');

insert into messaging.conversations (kind, direct_pair)
values ('direct', array[least(actors.actor_of(:'m_id'), actors.actor_of(:'blk_id')),
                        greatest(actors.actor_of(:'m_id'), actors.actor_of(:'blk_id'))])
returning conversation_id as id \gset mc_
insert into messaging.participants (conversation_id, actor_id)
values (:'mc_id', actors.actor_of(:'m_id')), (:'mc_id', actors.actor_of(:'blk_id'));
select is(pg_temp.gets(:'blk_id', :'ava_id'), 'no', 'nor does a conversation with someone else');

-- A suspended member. The first photo shows by the profile's rule, the second only by the
-- conversation.
select tests.make_member() as id \gset s_
select pg_temp.block(:'a_id', :'s_id');
insert into messaging.conversations (kind, direct_pair)
values ('direct', array[least(actors.actor_of(:'a_id'), actors.actor_of(:'s_id')),
                        greatest(actors.actor_of(:'a_id'), actors.actor_of(:'s_id'))])
returning conversation_id as id \gset sc_
insert into messaging.participants (conversation_id, actor_id)
values (:'sc_id', actors.actor_of(:'a_id')), (:'sc_id', actors.actor_of(:'s_id'));
select pg_temp.photo(:'m_id', 'avatar') as id \gset mava_
insert into actors.member_profiles (actor_id, display_name, avatar_media_id)
values (actors.actor_of(:'m_id'), 'Test Member', :'mava_id')
on conflict (actor_id) do update set avatar_media_id = excluded.avatar_media_id;
select is(pg_temp.gets(:'s_id', :'mava_id') || pg_temp.gets(:'s_id', :'ava_id'), 'yesyes',
  'a member gets another member''s photo and that of someone they talk with');
select identity.advance(:'s_id', 'suspend') as state \gset susp_
select is(pg_temp.gets(:'s_id', :'mava_id'), 'no', 'a suspended member does not get another member''s');
select is(pg_temp.gets(:'s_id', :'ava_id'), 'no', 'nor that of someone they have a conversation with');

-- A hidden profile.
insert into moderation.hidden_subjects (subject_type, subject_id)
values ('profile', actors.actor_of(:'a_id'));
select is(pg_temp.gets(:'m_id', :'ava_id'), 'no', 'a hidden profile''s photo does not show');
select is(pg_temp.gets(:'org_id', :'ava_id') || pg_temp.gets(:'dm_id', :'ava_id')
          || pg_temp.gets(:'mod_id', :'ava_id'), 'nonono',
  'nor in a group, a conversation or to staff, whose lists leave it out');
select is(pg_temp.gets(:'a_id', :'ava_id'), 'yes', 'its owner still gets it');
select pg_temp.block(:'m_id', :'a_id');
select is(pg_temp.gets(:'m_id', :'ava_id'), 'no', 'the list of people I blocked does not show it');
delete from graph.blocks where blocker_actor_id = actors.actor_of(:'m_id');
delete from moderation.hidden_subjects where subject_type = 'profile';

-- Group photos ----------------------------------------------------------------------
select pg_temp.photo(:'org_id', 'group') as id \gset gp_
select pg_temp.photo(:'org_id', 'group') as id \gset gone_
update groups.groups set photo_media_id = :'gp_id' where group_id = :'g_id';
select is(pg_temp.gets(:'blk_id', :'gp_id'), 'yes', 'a group''s photo shows to its members');
select is(pg_temp.gets(:'m_id', :'gp_id'), 'yes', 'and to everyone who can find the group');
select is(pg_temp.gets(:'gate_id', :'gp_id'), 'no', 'not to an account still signing up');
select is(pg_temp.gets(:'m_id', :'gone_id'), 'no', 'a group photo no group uses does not show');
update groups.groups set state = 'archived' where group_id = :'g_id';
select is(pg_temp.gets(:'blk_id', :'gp_id') || pg_temp.gets(:'m_id', :'gp_id')
          || pg_temp.gets(:'mod_id', :'gp_id') || pg_temp.gets(:'adm_id', :'gp_id'), 'nononono',
  'an archived group''s photo shows to no member, nor to staff');
select is(pg_temp.gets(:'org_id', :'gp_id'), 'yes', 'only to the member who uploaded it');
select is(pg_temp.gets(:'org_id', :'ava_id'), 'no',
  'and its organizer no longer gets the photo of a member who blocked them');
update groups.groups set state = 'active' where group_id = :'g_id';

-- Post photos -----------------------------------------------------------------------
select pg_temp.photo(:'a_id', 'post') as id \gset pub_
select pg_temp.photo(:'a_id', 'post') as id \gset grp_
select pg_temp.photo(:'a_id', 'post') as id \gset held_
select pg_temp.photo(:'a_id', 'post') as id \gset del_
select pg_temp.photo(:'a_id', 'post') as id \gset free_
select pg_temp.post(:'a_id', null, :'pub_id') as id \gset post_
select pg_temp.post(:'a_id', :'g_id', :'grp_id'), pg_temp.post(:'a_id', null, :'held_id', 'held'),
       pg_temp.post(:'a_id', null, :'del_id', 'deleted');
select is(pg_temp.gets(:'m_id', :'pub_id'), 'yes', 'a post''s photo shows to whoever sees the post');
select is(pg_temp.gets(:'blk_id', :'pub_id'), 'no', 'not to someone the author blocked');
select is(pg_temp.gets(:'mod_id', :'pub_id'), 'yes', 'a moderator the author blocked sees it');
select is(pg_temp.gets(:'org_id', :'grp_id'), 'yes', 'as does the organizer of the group it is in');
select is(pg_temp.gets(:'m_id', :'grp_id'), 'no', 'a private group''s post keeps its photo inside');
select is(pg_temp.gets(:'m_id', :'held_id') || pg_temp.gets(:'m_id', :'del_id')
          || pg_temp.gets(:'m_id', :'free_id'), 'nonono',
  'a held or deleted post''s photo does not show, nor one no post uses');
select is(pg_temp.gets(:'a_id', :'held_id') || pg_temp.gets(:'a_id', :'free_id'), 'yesyes',
  'its owner gets both, as the composer needs');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'post_id');
select is(pg_temp.gets(:'m_id', :'pub_id'), 'no', 'a hidden post''s photo does not show');
delete from moderation.hidden_subjects where subject_type = 'post';

-- Photos in a moderation case (0112): a held post opens one by itself -------------------
select is(pg_temp.gets(:'mod_id', :'held_id') || pg_temp.gets(:'adm_id', :'held_id'), 'yesyes',
  'the photo of a post held for review shows to the people who decide its case');
select is(pg_temp.gets(:'mod_id', :'grp_id') || pg_temp.gets(:'adm_id', :'grp_id'), 'nono',
  'a private group''s post that no case names does not');
insert into moderation.hidden_subjects (subject_type, subject_id)
values ('profile', actors.actor_of(:'a_id'));
select is(pg_temp.gets(:'mod_id', :'ava_id'), 'no', 'a hidden profile''s photo does not show to a moderator');
with c as (
  insert into moderation.cases (subject_type, subject_id, scope_kind)
  values ('profile', actors.actor_of(:'a_id'), 'global') returning case_id)
insert into moderation.evidence (case_id, snapshot)
select case_id, actors.profile_snapshot(actors.actor_of(:'a_id')) from c;
select is(pg_temp.gets(:'mod_id', :'ava_id'), 'yes', 'until a case names it');
select is(pg_temp.gets(:'m_id', :'ava_id') || pg_temp.gets(:'m_id', :'held_id'), 'nono',
  'and neither shows to a member because of a case');
delete from moderation.hidden_subjects where subject_type = 'profile';

-- Claim proof and screenshots, as before --------------------------------------------
select pg_temp.photo(:'a_id', 'claim') as id \gset cl_
select pg_temp.photo(:'a_id', 'feedback') as id \gset fb_
select is(pg_temp.gets(:'a_id', :'cl_id') || pg_temp.gets(:'mod_id', :'cl_id')
          || pg_temp.gets(:'adm_id', :'cl_id') || pg_temp.gets(:'m_id', :'cl_id'), 'yesyesyesno',
  'claim proof shows to its owner and staff');
select is(pg_temp.gets(:'a_id', :'fb_id') || pg_temp.gets(:'mod_id', :'fb_id')
          || pg_temp.gets(:'adm_id', :'fb_id') || pg_temp.gets(:'m_id', :'fb_id'), 'yesnonono',
  'a screenshot shows to its owner only');

-- An account waiting to be deleted sees nothing and is not shown.
select identity.advance(:'a_id', 'request_deletion');
select is(pg_temp.gets(:'a_id', :'ava_id'), 'no', 'an account waiting to be deleted reads no photo');
select is(pg_temp.gets(:'m_id', :'ava_id') || pg_temp.gets(:'m_id', :'pub_id'), 'nono',
  'and its photos stop showing');
select is(pg_temp.gets(:'dm_id', :'ava_id'), 'no', 'also to someone they have a conversation with');

-- Who may ask ------------------------------------------------------------------------
select is(
  array(select polname::text from pg_policy where polrelid = 'media.media'::regclass
          and polcmd = 'r' order by 1),
  array['media_case_photos', 'media_conversation_photos', 'media_group_photos', 'media_member_photos',
        'media_post_photos', 'media_visible'],
  'each module says who sees its own photos');
select ok(
  not has_function_privilege('anon', 'groups.avatar_visible(uuid)', 'execute')
  and not has_function_privilege('anon', 'groups.photo_visible(uuid)', 'execute')
  and not has_function_privilege('anon', 'messaging.avatar_visible(uuid)', 'execute'),
  'visitors cannot ask');

-- Cost: a page's worth of ids, with more photos than that around ------------------------
create temp table crowd as
select n, tests.make_member() as account_id, gen_random_uuid() as avatar, gen_random_uuid() as photo
from generate_series(1, 400) n;
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select x.id, c.account_id, x.purpose, x.bucket, c.account_id::text || '/' || x.id::text, 10, 10, 100
from crowd c cross join lateral (values (c.avatar, 'avatar', 'media'), (c.photo, 'post', 'posts'))
  x (id, purpose, bucket);
insert into actors.member_profiles (actor_id, display_name, avatar_media_id)
select actors.actor_of(c.account_id), 'Member ' || c.n, c.avatar from crowd c
on conflict (actor_id) do update set avatar_media_id = excluded.avatar_media_id;
insert into content.posts (author_actor_id, account_id, photo_media_ids, content_language)
select actors.actor_of(c.account_id), c.account_id, array[c.photo], 'en' from crowd c;
-- The reader talks with each of them.
insert into messaging.conversations (kind, direct_pair)
select 'direct', array[least(actors.actor_of(:'m_id'), x.actor_id), greatest(actors.actor_of(:'m_id'), x.actor_id)]
from (select actors.actor_of(c.account_id) as actor_id from crowd c) x;
insert into messaging.participants (conversation_id, actor_id)
select c.conversation_id, x.actor_id
from messaging.conversations c cross join lateral unnest(c.direct_pair) x (actor_id)
where actors.actor_of(:'m_id') = any (c.direct_pair)
on conflict do nothing;
analyze media.media; analyze actors.member_profiles; analyze content.posts; analyze actors.actors;
analyze messaging.conversations; analyze messaging.participants;

create function pg_temp.scans(account uuid, ids uuid[]) returns text
language plpgsql as $$
declare
  rels regclass[] := array['media.media', 'actors.member_profiles', 'content.posts',
                            'messaging.conversations'];
  before bigint := (select sum(pg_stat_get_xact_numscans(r)) from unnest(rels) r);
  n integer;
begin
  perform tests.set_member(account);
  select count(*) into n from api.media_view v where v.media_id = any (ids);
  perform tests.reset_role();
  return n || ' rows, ' || ((select sum(pg_stat_get_xact_numscans(r)) from unnest(rels) r) - before)
    || ' table scans';
end $$;
select is(pg_temp.scans(:'m_id', array(select avatar from crowd where n <= 50)),
  '50 rows, 0 table scans', 'fifty profile photos are found through indexes');
select is(pg_temp.scans(:'m_id', array(select photo from crowd where n <= 50)),
  '50 rows, 0 table scans', 'and so are fifty post photos');
-- Someone who blocked the reader, so only the conversation shows the photo.
select pg_temp.block(account_id, :'m_id') from crowd where n = 60;
select pg_stat_get_xact_numscans('messaging.conversations_direct_pair'::regclass) as n \gset pairs_
select is(pg_temp.gets(:'m_id', (select avatar from crowd where n = 60)), 'yes',
  'among many conversations the one with this person is found');
select cmp_ok(pg_stat_get_xact_numscans('messaging.conversations_direct_pair'::regclass), '>', :pairs_n::bigint,
  'by the two people in it');

select * from finish();
rollback;

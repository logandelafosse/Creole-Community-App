-- K55: the group page and lists. group_view carries my membership and what I
-- may do; group_members is for members only, with hidden profiles masked;
-- actor_groups lists an actor's public groups and the groups we share; joining
-- brings a group's posts into Following.
begin;
select plan(37);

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

-- What group_view says I am and may do, or 'none' when there is no row.
create function pg_temp.view(account uuid, g uuid) returns text
language sql as $$
  select coalesce(pg_temp.as_account(account, format(
    'select row(name, member_count, my_role, requested, may_read, may_post, may_join,
                may_leave, may_see_members)::text
     from api.group_view(%L)', g)), 'none')
$$;

-- The member list as (name, role, has a picture, hidden), in order, or the error.
create function pg_temp.members(account uuid, g uuid, at timestamptz default null,
                                id uuid default null, size integer default 30)
returns text
language sql as $$
  select coalesce(pg_temp.as_account(account, format(
    'select string_agg(row(name, role, avatar_media_id is not null, hidden)::text, '';''
                       order by ord)
     from api.group_members(%L, %L, %L, %L) with ordinality m(actor_id, kind, name,
       avatar_media_id, hidden, role, joined_at, ord)', g, at, id, size)), '')
$$;

-- The names of an actor's groups as the caller sees them, or the error.
create function pg_temp.groups_of(account uuid, actor uuid) returns text
language sql as $$
  select coalesce(pg_temp.as_account(account, format(
    'select string_agg(name || '':'' || coalesce(my_role, ''-''), '','' order by ord)
     from api.actor_groups(%L) with ordinality g(group_id, name, description,
       photo_media_id, visibility, join_policy, member_count, my_role, ord)', actor)), '')
$$;

-- People: an owner, a member, an outsider, someone the owner blocks, someone
-- whose profile is hidden, someone whose actor is inactive.
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset x_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset h_
select tests.make_member() as id \gset i_
select actors.actor_of(:'o_id') as id \gset oa_
select actors.actor_of(:'m_id') as id \gset ma_
select actors.actor_of(:'x_id') as id \gset xa_
select actors.actor_of(:'b_id') as id \gset ba_
select actors.actor_of(:'h_id') as id \gset ha_
select actors.actor_of(:'i_id') as id \gset ia_
update actors.member_profiles set display_name = 'Olive' where actor_id = :'oa_id';
update actors.member_profiles set display_name = 'Max' where actor_id = :'ma_id';
update actors.member_profiles set display_name = 'Bea' where actor_id = :'ba_id';
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select m, :'h_id', 'avatar', 'media', :'h_id' || '/' || m, 1, 1, 1 from gen_random_uuid() m
returning media_id as id \gset avatar_
update actors.member_profiles set display_name = 'Hal', avatar_media_id = :'avatar_id'
where actor_id = :'ha_id';
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'oa_id', :'ba_id');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'ha_id');

insert into groups.groups (name, visibility, join_policy)
values ('Porch Talk', 'public', 'open') returning group_id as id \gset pub_
insert into groups.groups (name, visibility, join_policy)
values ('Quiet Room', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.groups (name, visibility, join_policy)
values ('Gone Club', 'public', 'open') returning group_id as id \gset gone_
insert into groups.memberships (group_id, actor_id, role, joined_at) values
  (:'pub_id', :'oa_id', 'owner', '2026-12-01'),
  (:'pub_id', :'ma_id', 'member', '2026-12-02'),
  (:'pub_id', :'ba_id', 'member', '2026-12-03'),
  (:'pub_id', :'ha_id', 'member', '2026-12-04'),
  (:'pub_id', :'ia_id', 'member', '2026-12-05'),
  (:'priv_id', :'oa_id', 'owner', '2026-12-01'),
  (:'priv_id', :'ma_id', 'member', '2026-12-02'),
  (:'gone_id', :'oa_id', 'owner', '2026-12-01');
update actors.actors set status = 'inactive' where actor_id = :'ia_id';
update groups.groups set state = 'deleted' where group_id = :'gone_id';

-- group_view ------------------------------------------------------------------------
select is(pg_temp.view(:'m_id', :'pub_id'), '("Porch Talk",4,member,f,t,t,f,t,t)',
  'a member reads, posts, may leave and sees the members; not join again');
select is(pg_temp.view(:'o_id', :'pub_id'), '("Porch Talk",4,owner,f,t,t,f,f,t)',
  'the owner may not leave until they hand over');
select is(pg_temp.view(:'x_id', :'pub_id'), '("Porch Talk",4,,f,t,f,t,f,f)',
  'an outsider reads a public group and may join, but sees no member list');
select is(pg_temp.view(:'x_id', :'priv_id'), '("Quiet Room",2,,f,f,f,t,f,f)',
  'an outsider of a private group gets its card only: no posts, no members');
select is(pg_temp.as_account(:'x_id', format('select api.join(%L)', :'priv_id')), 'requested',
  'asking to join a private approval group');
select is(pg_temp.view(:'x_id', :'priv_id'), '("Quiet Room",2,,t,f,f,f,f,f)',
  'a pending request shows as requested, with nothing more to do but wait');
select is(pg_temp.view(:'m_id', :'gone_id'), 'none', 'a deleted group has no view');

select tests.set_anon();
select throws_ok(format('select * from api.group_view(%L)', :'pub_id'), '42501', null,
  'anon may not read a group view');
select tests.reset_role();
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select set_config('role', 'authenticated', true);
select throws_ok(format('select * from api.group_view(%L)', :'pub_id'), 'kv:unauthenticated',
  'a caller with no account is refused');
select tests.reset_role();
select tests.set_member(:'m_id');
select throws_ok(format('select * from groups.group_view(%L, %L)', :'m_id', :'pub_id'), '42501',
  null, 'a member may not call the module function directly');
select tests.reset_role();

-- group_members ---------------------------------------------------------------------
select is(pg_temp.members(:'m_id', :'pub_id'),
  '(Olive,owner,f,f);(Max,member,f,f);(Bea,member,f,f);(,member,f,t)',
  'a member sees active members by when they joined; a hidden profile has no name or picture');
select is(pg_temp.members(:'o_id', :'pub_id'), '(Olive,owner,f,f);(Max,member,f,f);(,member,f,t)',
  'someone blocked either way is left out of the list');
select is(pg_temp.members(:'h_id', :'pub_id'),
  '(Olive,owner,f,f);(Max,member,f,f);(Bea,member,f,f);(Hal,member,t,f)',
  'a member with a hidden profile sees their own name and picture');
select is(pg_temp.members(:'x_id', :'pub_id'), 'kv:forbidden',
  'an outsider of a public group gets no member list');
select is(pg_temp.members(:'x_id', :'priv_id'), 'kv:forbidden',
  'an outsider with a pending request to a private group gets no member list');
select is(pg_temp.members(:'m_id', :'priv_id'), '(Olive,owner,f,f);(Max,member,f,f)',
  'a member of a private group sees its members');
select is(pg_temp.members(:'m_id', :'pub_id', null, null, 2), '(Olive,owner,f,f);(Max,member,f,f)',
  'a page holds page_size rows');
select is(pg_temp.members(:'m_id', :'pub_id', '2026-12-02', :'ma_id', 2),
  '(Bea,member,f,f);(,member,f,t)', 'the next page starts after the cursor');
select is(pg_temp.members(:'m_id', :'pub_id', '2026-12-02', null), 'kv:invalid',
  'a half cursor is refused');
select is(pg_temp.members(:'m_id', :'gone_id'), 'kv:not_found', 'a deleted group is not found');
select is(pg_temp.members(:'b_id', :'pub_id'), '(Max,member,f,f);(Bea,member,f,f);(,member,f,t)',
  'the owner, who blocks this viewer, is left out of the viewer''s list');
insert into graph.mutes (muter_actor_id, muted_actor_id) values (:'ha_id', :'ma_id');
select is(pg_temp.members(:'h_id', :'pub_id'), '(Olive,owner,f,f);(Bea,member,f,f);(Hal,member,t,f)',
  'a member the viewer muted is left out');
select tests.set_anon();
select throws_ok(format('select * from api.group_members(%L)', :'pub_id'), '42501', null,
  'anon may not read a member list');
select tests.reset_role();

-- actor_groups ----------------------------------------------------------------------
select is(pg_temp.groups_of(:'x_id', :'oa_id'), 'Porch Talk:-',
  'an outsider sees the owner''s public groups only');
select is(pg_temp.groups_of(:'m_id', :'oa_id'), 'Porch Talk:member,Quiet Room:member',
  'a member also sees the private group they share, with their own role');
select is(pg_temp.groups_of(:'o_id', :'oa_id'), 'Porch Talk:owner,Quiet Room:owner',
  'my own profile shows all my active groups');
select is(pg_temp.groups_of(:'b_id', :'oa_id'), '', 'someone blocked sees none');
select is(pg_temp.groups_of(:'o_id', :'ba_id'), '', 'nor does the blocker');
select is(pg_temp.groups_of(:'m_id', :'ia_id'), '', 'an inactive actor has no groups to show');
select is(pg_temp.groups_of(:'x_id', :'ha_id'), '',
  'a profile a moderator hid shows no groups to another account');
select is(pg_temp.groups_of(:'h_id', :'ha_id'), 'Porch Talk:member',
  'its own account still sees its groups');
-- A hidden page in the public group: its manager still sees its groups.
select actors.upsert_organization('test', 'p68', 'Hidden Hall') as id \gset page_
insert into actors.page_roles (page_actor_id, account_id) values (:'page_id', :'o_id');
insert into groups.memberships (group_id, actor_id) values (:'pub_id', :'page_id');
select is(pg_temp.as_account(:'m_id', format(
    'select name from api.group_members(%L) where actor_id = %L', :'pub_id', :'page_id')),
  'Hidden Hall', 'a page in the member list shows its page name');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'page_id');
select is(pg_temp.groups_of(:'o_id', :'page_id') || '|' || pg_temp.groups_of(:'x_id', :'page_id'),
  'Porch Talk:owner|', 'a hidden page''s manager sees its groups; anyone else sees none');
select is(pg_temp.as_account(:'o_id', format(
    'select hidden::text from api.group_members(%L) where actor_id = %L', :'pub_id', :'page_id'))
  || '|' || pg_temp.as_account(:'m_id', format(
    'select hidden::text from api.group_members(%L) where actor_id = %L', :'pub_id', :'page_id')),
  'false|true', 'a hidden page is unmasked in the member list for its manager only');
select tests.set_anon();
select throws_ok(format('select * from api.actor_groups(%L)', :'oa_id'), '42501', null,
  'anon may not list an actor''s groups');
select tests.reset_role();

-- Joining brings the group's posts into Following -----------------------------------
insert into content.posts (author_actor_id, account_id, text, group_id, content_language)
values (:'oa_id', :'o_id', 'porch post', :'pub_id', 'en');
select is(pg_temp.as_account(:'x_id',
  'select coalesce(string_agg(text, '',''), '''') from api.get_timeline(''following'')'), '',
  'before joining, the group''s post is not in my Following feed');
select is(pg_temp.as_account(:'x_id', format('select api.join(%L)', :'pub_id')) ||
  pg_temp.as_account(:'x_id',
    'select string_agg(text, '','') from api.get_timeline(''following'')'),
  'joinedporch post', 'after joining, it is');

select * from finish();
rollback;

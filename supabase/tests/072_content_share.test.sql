-- K61: get_post says whether a post may be shared outside the app. A post in a
-- private group never may, even for a member who can read it, nor may a held
-- post; a published post with no group, or in a public group, may. A post that
-- is gone, or in a private group the caller isn't in, has no shareable value
-- (no post row is returned).
begin;
select plan(9);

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

create function pg_temp.post(account uuid, body text, grp uuid default null) returns uuid
language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
       text => %L, "group" => %L)', actors.actor_of(account), body, grp))::uuid
$$;

-- What get_post says about sharing: (shareable, unavailable).
create function pg_temp.share(account uuid, post uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select row(shareable, unavailable)::text from api.get_post(%L)', post))
$$;

-- A member of a public and a private group, and an outsider.
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset o_
select actors.actor_of(:'m_id') as id \gset ma_

insert into groups.groups (name, visibility, join_policy)
values ('Fiddlers', 'public', 'open') returning group_id as id \gset pub_
insert into groups.groups (name, visibility, join_policy)
values ('Kitchen', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.memberships (group_id, actor_id, role) values
  (:'pub_id', :'ma_id', 'member'),
  (:'priv_id', :'ma_id', 'member');

select pg_temp.post(:'m_id', 'Open to all') as id \gset free_
select pg_temp.post(:'m_id', 'In the public group', :'pub_id') as id \gset inpub_
select pg_temp.post(:'m_id', 'In the private group', :'priv_id') as id \gset inpriv_
select pg_temp.post(:'m_id', 'Deleted') as id \gset del_
select pg_temp.as_account(:'m_id', format('select api.delete_post(%L)::text', :'del_id'));

select is(pg_temp.share(:'o_id', :'free_id'), '(t,)', 'a post with no group may be shared');
select is(pg_temp.share(:'o_id', :'inpub_id'), '(t,)', 'a post in a public group may be shared');
select is(pg_temp.share(:'m_id', :'inpriv_id'), '(f,)',
  'a post in a private group may not be shared, even by a member who reads it');
select is(pg_temp.share(:'o_id', :'inpriv_id'), '(,private_group)',
  'an outsider gets no post to share from a private group');
select is(pg_temp.share(:'m_id', :'del_id'), '(,gone)', 'a deleted post has nothing to share');

-- A held post its author still sees may not be shared.
select pg_temp.post(:'m_id', 'Held') as id \gset held_
update content.posts set state = 'held' where post_id = :'held_id';
select is(pg_temp.share(:'m_id', :'held_id'), '(f,)',
  'a held post may not be shared, even by its author');
select is(content.shareable(null), true, 'a post with no group is in no group that stops sharing');

-- A public group made private: its posts stop being shareable.
update groups.groups set visibility = 'private', join_policy = 'approval' where group_id = :'pub_id';
select is(pg_temp.share(:'m_id', :'inpub_id'), '(f,)',
  'a post in a group that turned private may no longer be shared');

select is(pg_temp.as_account(:'o_id', format(
  'select content.shareable(%L)::text', :'priv_id')),
  'permission denied for function shareable', 'the helper is not callable by members');

select * from finish();
rollback;

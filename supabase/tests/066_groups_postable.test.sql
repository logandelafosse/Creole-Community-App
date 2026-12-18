-- K53: the groups a member may post in, for the composer's group choices.
begin;
select plan(10);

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

create function pg_temp.postable(account uuid) returns text
language sql as $$
  select coalesce(pg_temp.as_account(account,
    'select string_agg(row(name, visibility, my_role)::text, '';'')
     from api.postable_groups()'), '')
$$;

-- A member of two groups (one private), an outsider, a member who left, and a
-- member whose actor is inactive.
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset n_
select tests.make_member() as id \gset x_
select tests.make_member() as id \gset y_
select actors.actor_of(:'m_id') as id \gset ma_
select actors.actor_of(:'x_id') as id \gset xa_
select actors.actor_of(:'y_id') as id \gset ya_

insert into groups.groups (name, visibility, join_policy)
values ('Zoo Crew', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.groups (name, visibility, join_policy)
values ('Zoë''s Fiddlers', 'public', 'open') returning group_id as id \gset pub_
insert into groups.groups (name, visibility, join_policy)
values ('Bayou Walkers', 'public', 'open') returning group_id as id \gset gone_
insert into groups.groups (name, visibility, join_policy)
values ('Zydeco Fans', 'public', 'open') returning group_id as id \gset other_

insert into groups.memberships (group_id, actor_id, role) values
  (:'priv_id', :'ma_id', 'member'),
  (:'pub_id', :'ma_id', 'organizer'),
  (:'gone_id', :'ma_id', 'owner'),
  (:'priv_id', :'xa_id', 'member'),
  (:'other_id', :'ya_id', 'member');
update actors.actors set status = 'inactive' where actor_id = :'ya_id';
update groups.groups set state = 'deleted' where group_id = :'gone_id';
delete from groups.memberships where group_id = :'priv_id' and actor_id = :'xa_id';

select is(pg_temp.postable(:'m_id'),
  '("Zoë''s Fiddlers",public,organizer);("Zoo Crew",private,member)',
  'a member gets the active groups they belong to, by name ignoring accents, with their role');
select is(pg_temp.postable(:'n_id'), '', 'someone in no group gets none, public groups included');
select is(pg_temp.postable(:'x_id'), '', 'a member who left gets none');
select is(pg_temp.postable(:'y_id'), '',
  'a member whose actor is inactive gets none of its groups');
select is(
  (select count(*)::integer from groups.postable_groups(:'m_id')
   where not groups.can_post(:'m_id', group_id)), 0,
  'every group listed is one can_post allows');

select tests.set_anon();
select throws_ok('select * from api.postable_groups()', '42501', null,
  'anon may not call it');
select tests.reset_role();

select tests.set_member(:'m_id');
select throws_ok(format('select * from groups.postable_groups(%L)', :'m_id'), '42501', null,
  'a member may not call the module function directly');
select tests.reset_role();

select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select set_config('role', 'authenticated', true);
select throws_ok('select * from api.postable_groups()', 'kv:unauthenticated',
  'a caller with no account is refused');
select tests.reset_role();

select identity.advance(:'m_id', 'suspend') as done \gset
select is(pg_temp.postable(:'m_id'), 'kv:not_active',
  'an account whose access is suspended is refused, as by every other read');

-- The composer checks photos against MAX_POST_PHOTOS (@kv/content); it must
-- match the limit create_post enforces.
select is(kernel.config_int('content.max_photos', 0), 4,
  'content.max_photos is 4, as MAX_POST_PHOTOS in @kv/content');

select * from finish();
rollback;

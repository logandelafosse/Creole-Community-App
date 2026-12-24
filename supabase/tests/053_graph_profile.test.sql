-- K42: follower and following counts for a profile.
begin;
select plan(19);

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

create function pg_temp.counts(account uuid, actor uuid) returns text
language sql as $$
  select coalesce(pg_temp.as_account(account, format(
    'select row(followers, following)::text from api.follow_counts(%L)', actor)), 'none')
$$;

create function pg_temp.call(account uuid, fn text, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select ''ok'' from (select api.%s(%L)) x', fn, actor))
$$;

-- Whether api.actor_view gives the account this profile: '1' or '0'.
create function pg_temp.profile(account uuid, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select count(*)::text from api.actor_view where actor_id = %L', actor))
$$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset c_
select tests.make_member() as id \gset d_
select actors.actor_of(:'a_id') as id \gset aa_
select actors.actor_of(:'b_id') as id \gset ba_
select actors.actor_of(:'c_id') as id \gset ca_
select actors.actor_of(:'d_id') as id \gset da_

-- Bea, Cal and Dee follow Ada; Ada follows Bea.
select pg_temp.call(:'b_id', 'follow', :'aa_id') as done \gset
select pg_temp.call(:'c_id', 'follow', :'aa_id') as done \gset
select pg_temp.call(:'d_id', 'follow', :'aa_id') as done \gset
select pg_temp.call(:'a_id', 'follow', :'ba_id') as done \gset

select is(pg_temp.counts(:'b_id', :'aa_id'), '(3,1)', 'counts followers and following');
select is(pg_temp.counts(:'a_id', :'aa_id'), '(3,1)', 'my own profile has counts');

-- Cal blocks Bea: Bea no longer counts Cal among Ada's followers.
select pg_temp.call(:'c_id', 'block', :'ba_id') as done \gset
select is(pg_temp.counts(:'b_id', :'aa_id'), '(2,1)', 'an actor hidden from me is not counted');
select is(pg_temp.counts(:'a_id', :'aa_id'), '(3,1)', 'others still count them');
select is(pg_temp.counts(:'b_id', :'ca_id'), 'none', 'a profile blocked by its owner has no counts');
select is(pg_temp.counts(:'c_id', :'ba_id'), 'none', 'nor one I block');
select is(pg_temp.profile(:'b_id', :'ca_id'), '0', 'nor is it in actor_view for the blocked member');
select is(pg_temp.profile(:'c_id', :'ba_id'), '0', 'or for the one who blocked');
select is(pg_temp.profile(:'a_id', :'ca_id'), '1', 'others still read it');
select is(pg_temp.profile(:'c_id', :'ca_id'), '1', 'and its owner reads their own');
insert into actors.actors (kind) values ('page') returning actor_id as bp \gset
insert into actors.pages (actor_id, name) values (:'bp', 'Porch Radio');
select pg_temp.call(:'a_id', 'block', :'bp') as done \gset
select is(pg_temp.profile(:'a_id', :'bp'), '0', 'a page I blocked is gone too');
insert into actors.page_roles (page_actor_id, account_id) values (:'bp', :'a_id');
select is(pg_temp.profile(:'a_id', :'bp'), '1', 'but not for its managers, who edit it');
select tests.set_service();
select is((select count(*)::integer from api.actor_view where actor_id in (:'ba_id', :'ca_id')), 2,
  'the server reads both');
select tests.reset_role();
select pg_temp.call(:'c_id', 'unblock', :'ba_id') as done \gset
select is(pg_temp.profile(:'b_id', :'ca_id'), '1', 'after an unblock it is back');
select pg_temp.call(:'c_id', 'block', :'ba_id') as done \gset

-- A mute hides posts only: the profile and its lists stay readable.
select pg_temp.call(:'a_id', 'mute', :'da_id') as done \gset
select is(pg_temp.counts(:'a_id', :'da_id'), '(0,1)', 'a muted profile still has counts');
select is(pg_temp.profile(:'a_id', :'da_id'), '1', 'and stays in actor_view');
select is(
  pg_temp.as_account(:'a_id', format('select count(*)::text from api.following(%L)', :'da_id')),
  '1', 'and its lists still read');

-- An actor that left has no counts.
update actors.actors set status = 'inactive' where actor_id = :'da_id';
select is(pg_temp.counts(:'b_id', :'da_id'), 'none', 'an inactive profile has no counts');
select is(pg_temp.counts(:'b_id', :'aa_id'), '(1,1)', 'and is not counted as a follower');

select * from finish();
rollback;

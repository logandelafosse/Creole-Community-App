-- 0097: the list of people and pages I mute, and no mute for a source's page.
begin;
select plan(27);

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

create function pg_temp.call(account uuid, fn text, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select ''ok'' from (select api.%s(%L)) x', fn, actor))
$$;

-- The caller's list in the order the server gives it.
create function pg_temp.muted(account uuid, args text default '') returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(string_agg(coalesce(name, ''(none)''), '','' order by n), '''')
     from (select row_number() over () n, name from api.my_muted(%s)) x', args))
$$;

create function pg_temp.can_mute(account uuid, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select row(muting, can_mute)::text from api.relationship(%L)', actor))
$$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset c_
select tests.make_account() as id \gset gate_
select actors.actor_of(:'a_id') as id \gset aa_
select actors.actor_of(:'b_id') as id \gset ba_
select actors.actor_of(:'c_id') as id \gset ca_
update actors.member_profiles set display_name = 'Bea' where actor_id = :'ba_id';
update actors.member_profiles set display_name = 'Cal' where actor_id = :'ca_id';
insert into actors.actors (kind) values ('page') returning actor_id as page \gset
insert into actors.pages (actor_id, name, organization_type) values (:'page', 'Porch Radio', 'media');
select page_actor_id as news from sources.sources where source_key = 'jou_jordi' \gset
select page_actor_id as import from sources.sources where source_key = 'nouzot' \gset

-- The list ------------------------------------------------------------------------------

select is(pg_temp.muted(:'a_id'), '', 'nobody muted yet');
select is(pg_temp.call(:'a_id', 'follow', :'ba_id'), 'ok', 'Ada follows Bea');
select is(pg_temp.call(:'a_id', 'mute', :'ba_id'), 'ok', 'and mutes her');
select is(
  pg_temp.as_account(:'a_id', format('select count(*)::text from api.following(%L)', :'aa_id')),
  '0', 'the Following list leaves a muted member out');
select is(pg_temp.muted(:'a_id'), 'Bea', 'so the list of whom I mute names them');
select is(pg_temp.call(:'a_id', 'mute', :'ca_id'), 'ok', 'a second member');
select is(pg_temp.call(:'a_id', 'mute', :'page'), 'ok', 'a page that is no source can be muted too');
update graph.mutes set created_at = case muted_actor_id
    when :'ba_id' then '2026-12-01 12:00Z'::timestamptz
    when :'ca_id' then '2026-12-02 12:00Z' else '2026-12-03 12:00Z' end
where muter_actor_id = :'aa_id';
select is(pg_temp.muted(:'a_id'), 'Porch Radio,Cal,Bea', 'newest first, people and pages');
select is(pg_temp.muted(:'b_id'), '', 'the muted member has no list and is not told');

-- Paging.
select is(pg_temp.muted(:'a_id', 'page_size => 2'), 'Porch Radio,Cal', 'a page of two');
select is(
  pg_temp.muted(:'a_id', format('%L, %L, 2', '2026-12-02 12:00Z', :'ca_id')), 'Bea',
  'and the rest from the last row');
select is(pg_temp.muted(:'a_id', 'now(), null'), 'kv:invalid', 'a cursor needs both parts');
select is(pg_temp.muted(:'a_id', 'page_size => 0'), 'kv:invalid', 'a page has a size');

-- Hidden and inactive profiles.
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'ca_id');
select is(pg_temp.muted(:'a_id'), 'Porch Radio,(none),Bea',
  'a hidden profile keeps its row, without a name, so it can be unmuted');
delete from moderation.hidden_subjects where subject_id = :'ca_id';
update actors.actors set status = 'inactive' where actor_id = :'ca_id';
select is(pg_temp.muted(:'a_id'), 'Porch Radio,Bea', 'an inactive account is left out');
update actors.actors set status = 'active' where actor_id = :'ca_id';
select is(pg_temp.muted(:'a_id'), 'Porch Radio,Cal,Bea', 'and is back when it is active again');

select is(pg_temp.call(:'a_id', 'unmute', :'ba_id'), 'ok', 'unmute from the list');
select is(pg_temp.muted(:'a_id'), 'Porch Radio,Cal', 'takes the row away');
select is(
  pg_temp.as_account(:'a_id', format('select count(*)::text from api.following(%L)', :'aa_id')),
  '1', 'and Bea is back in Following');

select is(pg_temp.muted(:'gate_id'), 'kv:not_active', 'an account at the gate has no list');
select tests.set_service();
select throws_ok('select * from api.my_muted()', 'kv:unauthenticated', 'nor does a caller with no account');
select tests.reset_role();

-- A source's page -----------------------------------------------------------------------

select is(pg_temp.can_mute(:'a_id', :'ca_id'), '(t,t)', 'a member can be muted');
select is(pg_temp.can_mute(:'a_id', :'news'), '(f,f)', 'a source''s page says it cannot');
select is(pg_temp.call(:'a_id', 'mute', :'news'), 'kv:invalid', 'and the mute is refused');
select is(pg_temp.call(:'a_id', 'mute', :'import'), 'kv:invalid', 'for every source''s page');
-- One muted before this rule.
insert into graph.mutes (muter_actor_id, muted_actor_id) values (:'aa_id', :'news');
select is(pg_temp.muted(:'a_id'), 'Jou Jòrdi,Porch Radio,Cal', 'one muted before is on the list');
select is(
  pg_temp.call(:'a_id', 'unmute', :'news') || pg_temp.muted(:'a_id'), 'okPorch Radio,Cal',
  'and can be unmuted');

select * from finish();
rollback;

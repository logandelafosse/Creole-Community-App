-- K34: actors, member profiles, pages, and who can act as whom.
begin;
select plan(20);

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

-- A member actor and an empty profile appear when an account becomes active.
select tests.make_account() as id \gset gate_
select is(actors.actor_of(:'gate_id'), null, 'an account at the gate has no actor');

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select actors.actor_of(:'a_id') as id \gset a_actor_
select actors.actor_of(:'b_id') as id \gset b_actor_
select is(
  (select row(kind, status)::text from actors.actors where actor_id = :'a_actor_id'),
  '(member,active)', 'an active account has an active member actor');
select ok(
  exists (select from actors.member_profiles where actor_id = :'a_actor_id' and display_name is null),
  'with an empty profile');

-- Pages: one managed by A, one managed by nobody, one inactive.
select actors.upsert_organization('test', 'p1', 'Page One', null, 'cultural') as id \gset p1_
select actors.upsert_organization('test', 'p2', 'Page Two') as id \gset p2_
select actors.upsert_organization('test', 'p3', 'Page Three') as id \gset p3_
insert into actors.page_roles (page_actor_id, account_id) values
  (:'p1_id', :'a_id'), (:'p3_id', :'a_id');
update actors.actors set status = 'inactive' where actor_id = :'p3_id';

-- can_act_as matrix.
select is(actors.can_act_as(:'a_id', :'a_actor_id'), true, 'a member acts as themselves');
select is(actors.can_act_as(:'a_id', :'p1_id'), true, 'and as a page they manage');
select is(actors.can_act_as(:'a_id', :'b_actor_id'), false, 'not as another member');
select is(actors.can_act_as(:'a_id', :'p2_id'), false, 'not as a page they do not manage');
select is(actors.can_act_as(:'a_id', :'p3_id'), false, 'not as an inactive page they manage');
select is(actors.can_act_as(:'gate_id', :'p1_id'), false, 'an account at the gate acts as nothing');

-- What members read.
select is(
  pg_temp.as_account(:'b_id', format(
    'select row(kind, name, claimed)::text from api.actor_view where actor_id = %L', :'p1_id')),
  '(page,"Page One",f)', 'a member reads a page');
select is(
  pg_temp.as_account(:'b_id', format(
    'select count(*)::text from api.actor_view where actor_id in (%L, %L)', :'a_actor_id', :'p3_id')),
  '1', 'a member reads other members, but not inactive pages');
select is(
  pg_temp.as_account(:'a_id',
    'select string_agg(kind || coalesce(''/'' || name, ''''), '','' order by kind, name) from api.my_actors'),
  'member,page/Page One', 'my_actors is self plus the active pages I manage');
select is(
  pg_temp.as_account(:'b_id', 'select count(*)::text from actors.page_roles'),
  '0', 'a member cannot see who manages pages');
select is(
  pg_temp.as_account(:'gate_id', 'select count(*)::text from api.actor_view'),
  '0', 'an account still at the gate reads no profiles');

select tests.set_anon();
select throws_ok('select * from api.actor_view', '42501', null, 'anon cannot read profiles');
select tests.reset_role();

select is(
  pg_temp.as_account(:'a_id', $$insert into actors.actors (kind) values ('page') returning actor_id::text$$),
  'permission denied for table actors', 'actors cannot be written directly');

-- Deletion hides the member everywhere; cancelling brings the same actor back.
select identity.advance(:'a_id', 'request_deletion');
select is(
  pg_temp.as_account(:'b_id', format(
    'select count(*)::text from api.actor_view where actor_id = %L', :'a_actor_id')),
  '0', 'a deletion_pending member is not returned by actor_view');
select is(actors.can_act_as(:'a_id', :'p1_id'), false, 'and cannot act as their pages');
select identity.advance(:'a_id', 'cancel_deletion');
select is(
  (select row(actor_id::text = :'a_actor_id', status)::text
   from actors.actors where account_id = :'a_id'),
  '(t,active)', 'cancelling the deletion reactivates the same actor');

-- Sources refresh their pages, but a claimed page keeps its managers' details.
update actors.pages set claimed = true where actor_id = :'p2_id';
select is(
  row(actors.upsert_organization('test', 'p2', 'Renamed') = :'p2_id'::uuid,
      (select name from actors.pages where actor_id = :'p2_id'))::text,
  '(t,"Page Two")', 'upsert_organization keeps the page id and leaves a claimed page alone');

select * from finish();
rollback;

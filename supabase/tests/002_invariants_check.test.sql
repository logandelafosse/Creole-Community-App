-- K18: the invariant check catches what it should, and exemptions work.
begin;
select plan(11);

create schema demo;

create table demo.things (id int);
select ok(
  ('rls', 'demo.things') in (select rule, object from tests.invariant_violations()),
  'a table without RLS is a violation'
);
alter table demo.things enable row level security;
select ok(
  ('rls', 'demo.things') not in (select rule, object from tests.invariant_violations()),
  'turning RLS on clears it'
);

create function demo.create_thing() returns void language sql security definer as 'select 1';
-- New functions start closed (0085); open this one to PUBLIC on purpose.
grant execute on function demo.create_thing() to public;
select ok(
  ('definer_search_path', 'demo.create_thing()') in (select rule, object from tests.invariant_violations()),
  'a definer function without search_path is a violation'
);
select ok(
  ('definer_execute', 'demo.create_thing()') in (select rule, object from tests.invariant_violations()),
  'a definer function executable by public is a violation'
);
select ok(
  ('emit', 'demo.create_thing()') in (select rule, object from tests.invariant_violations()),
  'a write RPC that does not emit is a violation'
);

insert into kernel.invariant_exemptions (object, rule, reason)
values ('demo.create_thing()', 'emit', 'demo function used only by this test');
select ok(
  ('emit', 'demo.create_thing()') not in (select rule, object from tests.invariant_violations()),
  'an exemption row clears the violation'
);

create view api.demo_things as select id from demo.things;
select ok(
  ('security_invoker', 'api.demo_things') in (select rule, object from tests.invariant_violations()),
  'an api view without security_invoker is a violation'
);
alter view api.demo_things set (security_invoker = true);
select ok(
  ('security_invoker', 'api.demo_things') not in (select rule, object from tests.invariant_violations()),
  'security_invoker clears it'
);

create function api.demo_forget(id int) returns void language sql security definer
set search_path = '' as 'select 1';
revoke execute on function api.demo_forget(int) from public, anon;
grant execute on function api.demo_forget(int) to authenticated;
select ok(
  ('write_listed', 'api.demo_forget(integer)') in (select rule, object from tests.invariant_violations()),
  'an api function members can call that may write, and is not a write RPC, is a violation'
);
insert into kernel.write_rpcs (object) values ('api.demo_forget(int)');
select ok(
  ('write_listed', 'api.demo_forget(integer)') not in (select rule, object from tests.invariant_violations())
  and ('emit', 'api.demo_forget(integer)') in (select rule, object from tests.invariant_violations()),
  'listing it in kernel.write_rpcs (any spelling of the types) makes it a write RPC, checked for emit'
);
delete from kernel.write_rpcs where object = 'api.demo_forget(int)';
insert into kernel.invariant_exemptions (object, rule, reason)
values ('api.demo_forget(int)', 'write_listed', 'demo function used only by this test');
select ok(
  ('write_listed', 'api.demo_forget(integer)') not in (select rule, object from tests.invariant_violations()),
  'a write_listed exemption clears it, whatever spelling the exemption uses'
);

select * from finish();
rollback;

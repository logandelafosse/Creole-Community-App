-- K18: the invariant check catches what it should, and exemptions work.
begin;
select plan(8);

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

select * from finish();
rollback;

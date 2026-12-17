-- K49: a dispatcher run hands back the leased events it never reached.
begin;
select plan(7);

delete from kernel.domain_events;
select kernel.emit('test.first', '{"n": 1}');
select kernel.emit('test.second', '{"n": 2}');
select kernel.emit('test.third', '{"n": 3}');

select ok(has_function_privilege('service_role', 'api.outbox_release(bigint[])', 'execute'),
  'the server may release events');
select ok(
  not has_function_privilege('authenticated', 'api.outbox_release(bigint[])', 'execute')
  and not has_function_privilege('anon', 'api.outbox_release(bigint[])', 'execute')
  and not has_function_privilege('authenticated', 'kernel.release_events(bigint[])', 'execute'),
  'members and visitors may not');

select tests.set_service();
create temp table claimed on commit drop as select * from api.outbox_claim(3);
select is(api.outbox_delivered(array(select id from claimed where event_type = 'test.first')), 1,
  'one event is delivered');
select is(api.outbox_release(array(select id from claimed)), 2,
  'the others are released; a delivered event is not');
select is(
  (select array_agg(row(attempts, locked_until is null)::text order by id) from kernel.domain_events
   where event_type in ('test.second', 'test.third')),
  array['(0,t)', '(0,t)'], 'without their lease, and without the attempt the claim counted');
select is((select array_agg(event_type order by id) from api.outbox_claim(10)),
  array['test.second', 'test.third'], 'the next run claims them at once');
select is(api.outbox_release(array(select id from claimed where event_type = 'test.second')
  || array[-1::bigint]), 1, 'an unknown id is ignored');

select tests.reset_role();
select * from finish();
rollback;

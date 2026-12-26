-- 0102: an event parked after its last try fails outbox_parked until it is acknowledged or
-- put back in the queue, with the statements of docs/runbook/outbox-lag.md.
begin;
select plan(16);

create function pg_temp.checked(key text) returns text
language plpgsql as $$
declare r text;
begin
  perform tests.set_service();
  select h.status || ':' || h.level || ':' || h.observed || ':' || h.items || ':' || h.detail
  into r from api.health_checks() h where h.check_key = checked.key;
  perform tests.reset_role();
  return r;
end $$;
-- Whether the alert is open, as health-watch reads it.
create function pg_temp.alert() returns text
language plpgsql as $$
declare r text;
begin
  perform tests.set_service();
  select case when a.resolved then 'fine' else 'failing' end into r
  from api.health_alerts() a where a.check_key = 'outbox_parked';
  perform tests.reset_role();
  return coalesce(r, 'none');
end $$;
-- Claim and fail the event until it is parked; how many tries it took.
create function pg_temp.give_up(event bigint) returns integer
language plpgsql as $$
declare
  answer text;
  tries integer := 0;
begin
  loop
    update kernel.domain_events set next_attempt_at = now() where id = event;
    perform tests.set_service();
    perform api.outbox_claim(100);
    answer := api.outbox_failed(event, 'notifications.deliver:unknown');
    perform tests.reset_role();
    tries := tries + 1;
    exit when answer = 'parked' or tries > 20;
  end loop;
  return tries;
end $$;

select is(pg_temp.checked('outbox_parked'), 'pass:ticket:0:0:parked_events', 'with nothing parked it passes');
insert into kernel.domain_events (event_type, created_at) values ('test.one', now() - interval '3 hours')
returning id as id \gset one_
select is(pg_temp.checked('outbox_parked'), 'pass:ticket:0:0:parked_events',
  'an event still being tried is not counted here');
select is(pg_temp.give_up(:one_id), 8, 'the event is parked after eight tries');
select is(pg_temp.checked('outbox_lag'), 'pass:page:0:0:lag_seconds', 'the lag check no longer sees it');
select is(pg_temp.checked('outbox_parked'), 'fail:ticket:1:1:parked_events', 'the parked check fails');
select is(pg_temp.alert(), 'failing', 'and is an open alert');
update kernel.domain_events set parked_at = now() - interval '30 days' where id = :one_id;
select is(pg_temp.checked('outbox_parked'), 'fail:ticket:1:1:parked_events', 'it still fails a month later');

-- Acknowledge.
insert into kernel.domain_events (event_type) values ('test.two') returning id as id \gset two_
select pg_temp.give_up(:two_id) \g /dev/null
select is(pg_temp.checked('outbox_parked'), 'fail:ticket:2:2:parked_events', 'a second one counts too');
update kernel.domain_events set acknowledged_at = now() where parked_at is not null and id in (:one_id);
select is(pg_temp.checked('outbox_parked'), 'fail:ticket:1:1:parked_events',
  'one is acknowledged, the other keeps it failing');
update kernel.domain_events set acknowledged_at = now() where parked_at is not null and id in (:two_id);
select is(pg_temp.checked('outbox_parked'), 'pass:ticket:0:0:parked_events', 'both acknowledged, it passes');
select is((select count(*)::integer from kernel.domain_events
           where id in (:one_id, :two_id) and delivered_at is null and parked_at is not null),
  2, 'they stay as they are, and no run tries them');

-- Put back, then parked again.
update kernel.domain_events set acknowledged_at = now() - interval '1 day' where id = :two_id;
update kernel.domain_events set parked_at = null, attempts = 0, next_attempt_at = now()
where parked_at is not null and id in (:two_id);
select is(pg_temp.checked('outbox_parked'), 'pass:ticket:0:0:parked_events', 'one put back is tried again');
select is(pg_temp.give_up(:two_id), 8, 'with its eight tries');
select is(pg_temp.checked('outbox_parked'), 'fail:ticket:1:1:parked_events',
  'parked again after it was acknowledged, it counts again');
update kernel.domain_events set parked_at = null, attempts = 0, next_attempt_at = now()
where parked_at is not null and id in (:two_id);
select tests.set_service();
select is(api.outbox_delivered(array[:two_id]::bigint[]), 1, 'and once it is put back and delivered');
select tests.reset_role();
select is(pg_temp.checked('outbox_parked'), 'pass:ticket:0:0:parked_events', 'the check passes');

select * from finish();
rollback;

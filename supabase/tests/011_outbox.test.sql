-- K23: outbox claim, delivery, retry, parking, job runs and status.
begin;
select plan(26);

delete from kernel.domain_events;
select kernel.emit('test.first', '{"n": 1}');
select kernel.emit('test.second', '{"n": 2}');
select kernel.emit('test.third', '{"n": 3}');
select kernel.emit('other.fourth', '{"n": 4}');

select is(
  (select array_agg(key order by key) from kernel.config where key like 'kernel.dispatch_%'),
  array['kernel.dispatch_backoff_seconds', 'kernel.dispatch_batch',
        'kernel.dispatch_lease_seconds', 'kernel.dispatch_max_attempts'],
  'dispatch defaults are in kernel.config'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'kernel.job_runs'::regclass),
  'RLS is on for kernel.job_runs'
);

-- Only the service role may call the api wrappers.
select ok(not has_function_privilege('anon', 'api.outbox_claim(integer)', 'execute'), 'anon cannot claim');
select ok(
  not has_function_privilege('authenticated', 'api.outbox_claim(integer)', 'execute'),
  'members cannot claim'
);
select ok(
  not has_function_privilege('authenticated', 'api.outbox_status()', 'execute'),
  'members cannot read outbox status'
);
select ok(has_function_privilege('service_role', 'api.outbox_claim(integer)', 'execute'), 'service role can claim');

select tests.set_service();

-- Claim in id order, up to n, and lease the rows.
create temp table first_claim on commit drop as select * from api.outbox_claim(2);
select is(
  (select array_agg(event_type order by id) from first_claim),
  array['test.first', 'test.second'],
  'claim returns the oldest rows first, up to n'
);
select is((select array_agg(attempts) from first_claim), array[1, 1], 'claim counts an attempt');

-- A second run never gets a leased row.
create temp table second_claim on commit drop as select * from api.outbox_claim(10);
select is(
  (select array_agg(event_type order by id) from second_claim),
  array['test.third', 'other.fourth'],
  'a second claim skips leased rows'
);
select is((select count(*)::int from api.outbox_claim(10)), 0, 'nothing is left to claim');

-- Deliver some; fail one.
select is(
  api.outbox_delivered(array(select id from first_claim where event_type = 'test.second')
    || array(select id from second_claim)),
  3,
  'outbox_delivered marks rows delivered'
);
select is(
  api.outbox_delivered(array(select id from second_claim)),
  0,
  'delivering twice changes nothing'
);
select is(
  api.outbox_failed((select id from first_claim where event_type = 'test.first'), 'route_failed'),
  'retry',
  'a failure under the attempt limit retries'
);

select tests.reset_role();
select ok(
  (select next_attempt_at > now() and locked_until is null and last_error = 'route_failed'
   from kernel.domain_events where event_type = 'test.first'),
  'a retry waits for backoff and drops its lease'
);
select is(
  (select extract(epoch from next_attempt_at - now())::int
   from kernel.domain_events where event_type = 'test.first'),
  30,
  'first backoff is the base delay'
);

-- A failing row does not block later rows of another type.
select kernel.emit('later.event', '{}');
select tests.set_service();
select is(
  (select array_agg(event_type) from api.outbox_claim(10)),
  array['later.event'],
  'later rows are claimed while a failed row waits'
);

-- Backoff over: claimable again. Lease over: claimable again.
select tests.reset_role();
update kernel.domain_events set next_attempt_at = now() - interval '1 second' where event_type = 'test.first';
update kernel.domain_events set locked_until = now() - interval '1 second' where event_type = 'later.event';
select tests.set_service();
select is(
  (select array_agg(event_type order by id) from api.outbox_claim(10)),
  array['test.first', 'later.event'],
  'rows come back after backoff or an expired lease'
);

-- Parking after the attempt limit.
select tests.reset_role();
update kernel.config set value = '2' where key = 'kernel.dispatch_max_attempts';
select tests.set_service();
select is(
  api.outbox_failed((select id from kernel.domain_events where event_type = 'test.first'), 'route_failed'),
  'parked',
  'a failure at the attempt limit parks the row'
);
select is(
  api.outbox_failed((select id from kernel.domain_events where event_type = 'test.first'), 'again'),
  null,
  'a parked row takes no more failures'
);
select tests.reset_role();
update kernel.domain_events set next_attempt_at = now() - interval '1 hour' where event_type = 'test.first';
select tests.set_service();
select is(
  (select count(*)::int from api.outbox_claim(10) where event_type = 'test.first'),
  0,
  'a parked row is never claimed'
);

-- Outbox status in one query.
select tests.reset_role();
update kernel.domain_events set created_at = now() - interval '90 seconds' where event_type = 'later.event';
select tests.set_service();
select results_eq(
  'select lag_seconds, pending, parked from api.outbox_status()',
  $$ values (90, 1::bigint, 1::bigint) $$,
  'outbox_status gives lag, pending and parked'
);

-- Backoff is capped at one hour.
select tests.reset_role();
update kernel.config set value = '20' where key = 'kernel.dispatch_max_attempts';
update kernel.domain_events set attempts = 15, locked_until = null where event_type = 'later.event';
select is(
  kernel.mark_failed((select id from kernel.domain_events where event_type = 'later.event'), 'x'),
  'retry',
  'retry below the raised limit'
);
select is(
  (select extract(epoch from next_attempt_at - now())::int
   from kernel.domain_events where event_type = 'later.event'),
  3600,
  'backoff is capped at one hour'
);

-- Job runs.
select tests.set_service();
select api.job_finish(api.job_start('dispatch-events'), 'ok', '{"delivered": 3}');
select tests.reset_role();
select results_eq(
  $$ select job, status, stats, finished_at is not null from kernel.job_runs
     where job = 'dispatch-events' order by id desc limit 1 $$,
  $$ values ('dispatch-events'::text, 'ok'::text, '{"delivered": 3}'::jsonb, true) $$,
  'a job run records its finish'
);
select throws_ok(
  $$ select kernel.start_job('Bad Name') $$,
  '23514',
  null,
  'job names are checked'
);

-- With no Vault secrets stored, the cron tick does nothing.
select is(kernel.dispatch_tick(), null, 'the cron tick is a no-op until configured');

select * from finish();
rollback;

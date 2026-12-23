-- Erasing a deleted account's feedback in the private repo (0084). Whenever a
-- member's item goes (purge step 85, or an account deleted outside the purge,
-- whose rows go by cascade), a trigger queues it in feedback.erasures: the
-- reference, the issue number (null for a pending item) and the admission time,
-- never an account id or text. Items prune_tick deletes for age leave a link
-- (feedback.issue_links) that is queued when the account goes.
-- api.next_feedback_erasures takes a leased batch and api.record_feedback_erasure
-- counts the try and finishes a row or keeps its error; both are for the server
-- only. prune_tick deletes finished rows after feedback.erasure_keep_days, and
-- the feedback_unerased check watches the queue.
begin;
select plan(66);

-- A valid reference for rows the test inserts itself: n written in base 31.
create function pg_temp.ref(n integer) returns text
language sql as $$
  select overlay(string_agg(substr('23456789ABCDEFGHJKMNPQRSTUVWXYZ',
                                   1 + ((n::bigint / (31::bigint ^ (5 - i))::bigint) % 31)::integer, 1),
                            '' order by i) placing '-' from 4 for 0)
  from generate_series(0, 5) i
$$;

create function pg_temp.hash(s text) returns text
language sql as $$ select encode(extensions.digest(s, 'sha256'), 'hex') $$;

-- Whether a role may run sql (false on a privilege error).
create function pg_temp.can_run(role text, sql text) returns boolean
language plpgsql as $$
begin
  if role = 'anon' then perform tests.set_anon();
  elsif role = 'service' then perform tests.set_service();
  else perform tests.set_member(tests.make_account()); end if;
  execute sql;
  perform tests.reset_role();
  return true;
exception when insufficient_privilege then
  perform tests.reset_role();
  return false;
end $$;

-- Runs sql as the server; its error message, or 'ok'.
create function pg_temp.as_service(sql text) returns text
language plpgsql as $$
begin
  perform tests.set_service();
  execute sql;
  perform tests.reset_role();
  return 'ok';
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- The server's next batch, as reference:issue (- for none), in the order given.
create function pg_temp.take() returns text[]
language plpgsql as $$
declare
  out text[];
begin
  perform tests.set_service();
  select coalesce(array_agg(n.reference || ':' || coalesce(n.issue_number::text, '-')), '{}')
  into out from api.next_feedback_erasures() n;
  perform tests.reset_role();
  return out;
end $$;

-- The feedback_unerased health check, as status:level:items:detail.
create function pg_temp.unerased() returns text
language plpgsql as $$
declare
  out text;
begin
  perform tests.set_service();
  select h.status || ':' || h.level || ':' || h.items || ':' || h.detail into out
  from api.health_checks() h where h.check_key = 'feedback_unerased';
  perform tests.reset_role();
  return out;
end $$;

select tests.make_member('fb-erase-a@example.test') as id \gset a_
select tests.make_member('fb-erase-b@example.test') as id \gset b_

-- Shape and privileges -------------------------------------------------------------------

select ok((select relrowsecurity from pg_class where oid = 'feedback.erasures'::regclass)
      and (select relrowsecurity from pg_class where oid = 'feedback.issue_links'::regclass),
  'RLS is on for feedback.erasures and feedback.issue_links');
select is(
  array(select distinct grantee::text from information_schema.role_table_grants
        where table_schema = 'feedback' and table_name in ('erasures', 'issue_links')
          and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC') order by 1),
  '{}'::text[], 'no API role holds a grant on the erasures or links table');
select is(
  array(select column_name::text from information_schema.columns
        where table_schema = 'feedback' and table_name = 'issue_links' order by ordinal_position),
  array['reference', 'account_id', 'issue_number', 'admitted_at', 'linked_at'],
  'a link holds the account, the reference, the issue number and times, no text');
select is(
  array(select column_name::text from information_schema.columns
        where table_schema = 'feedback' and table_name = 'erasures' order by ordinal_position),
  array['erasure_id', 'reference', 'issue_number', 'since', 'queued_at', 'attempts',
        'attempted_at', 'last_error', 'outcome', 'done_at'],
  'an erasure holds no account id and no text');
select is(
  array(select f || ' by ' || r
        from unnest(array['feedback.next_feedback_erasures()',
                          'feedback.record_feedback_erasure(bigint,text,text)',
                          'feedback.erase_tick()', 'feedback.purge_account(uuid)',
                          'feedback.prune_tick()', 'feedback.queue_item_erasure()',
                          'feedback.queue_link_erasure()']) f
        cross join unnest(array['public', 'anon', 'authenticated', 'service_role']) r
        where (r = 'public' and exists (
                 select from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                 where p.oid = f::regprocedure and x.grantee = 0 and x.privilege_type = 'EXECUTE'))
           or (r <> 'public' and has_function_privilege(r, f::regprocedure, 'execute'))
        order by 1),
  '{}'::text[], 'no new or changed feedback function is executable by PUBLIC or an API role');
select ok(not pg_temp.can_run('anon', 'select * from api.next_feedback_erasures()')
      and not pg_temp.can_run('member', 'select * from api.next_feedback_erasures()'),
  'visitors and members cannot take erasures');
select ok(not pg_temp.can_run('anon', 'select api.record_feedback_erasure(1, ''erased'', null)')
      and not pg_temp.can_run('member', 'select api.record_feedback_erasure(1, ''erased'', null)'),
  'visitors and members cannot record erasures');
select is(
  array(select object from tests.invariant_violations() where object ~ 'erasure' order by 1),
  '{}'::text[], 'the erasure functions and table break no structural rule');
select is(
  (select jsonb_object_agg(key, value) from kernel.config
   where key in ('feedback.erase_batch', 'feedback.erasure_keep_days')),
  '{"feedback.erase_batch": 25, "feedback.erasure_keep_days": 30}'::jsonb,
  'the batch and the keep time are seeded');

-- The purge step queues the account's items ---------------------------------------------

insert into feedback.submissions (idempotency_key, account_id, kind, reference, state,
  issue_number, sent_at, created_at)
values
  (gen_random_uuid(), :'b_id', 'problem', pg_temp.ref(1), 'sent', 41, now(), now() - interval '3 days'),
  (gen_random_uuid(), :'b_id', 'idea', pg_temp.ref(2), 'sent', 42, now(), now() - interval '2 days'),
  (gen_random_uuid(), :'a_id', 'problem', pg_temp.ref(4), 'sent', 44, now(), now() - interval '1 day');
insert into feedback.submissions (idempotency_key, account_id, kind, reference, created_at)
values (gen_random_uuid(), :'b_id', 'problem', pg_temp.ref(3), '2026-12-01T10:00:00Z');
insert into feedback.submissions (idempotency_key, device_hash, ip_hash, kind, reference)
values (gen_random_uuid(), pg_temp.hash('device'), pg_temp.hash('ip'), 'idea', pg_temp.ref(5));

select identity.request_deletion(:'b_id');
update identity.accounts set purge_at = now() - interval '1 minute' where account_id = :'b_id';
select lives_ok(format('select kernel.purge_account(%L)', :'b_id'), 'the account purge runs');
select is(
  array(select x.reference || ':' || coalesce(x.issue_number::text, '-') || ':' || x.attempts
               || ':' || (x.done_at is null)
        from feedback.erasures x order by x.reference),
  array[pg_temp.ref(1) || ':41:0:true', pg_temp.ref(2) || ':42:0:true',
        pg_temp.ref(3) || ':-:0:true'],
  'each of its items is queued, a pending one without an issue number');
select is((select since from feedback.erasures where reference = pg_temp.ref(3)),
  '2026-12-01T10:00:00Z'::timestamptz, 'with the item''s admission time, where a look-up starts');
select is((select count(*)::integer from feedback.submissions where account_id = :'b_id'), 0,
  'its items are gone from feedback.submissions');
select ok(not exists (select from feedback.erasures where reference in (pg_temp.ref(4), pg_temp.ref(5))),
  'another member''s items and visitors'' items are not queued');
select lives_ok(format('select feedback.purge_account(%L)', :'b_id'), 'running the step again is safe');
select is((select count(*)::integer from feedback.erasures), 3, 'and queues nothing more');

-- Taking a batch -------------------------------------------------------------------------

select is(pg_temp.take(),
  array[pg_temp.ref(1) || ':41', pg_temp.ref(2) || ':42', pg_temp.ref(3) || ':-'],
  'the server takes every undone erasure, oldest queued first');
select is(
  array(select x.attempts || ':' || (x.attempted_at = now()) from feedback.erasures x order by x.reference),
  array['0:true', '0:true', '0:true'], 'a take leases each row and counts no attempt');
select is(pg_temp.take(), '{}'::text[], 'a leased row is not taken again within 10 minutes');
update feedback.erasures set attempted_at = now() - interval '11 minutes' where reference = pg_temp.ref(2);
update feedback.erasures set attempted_at = now() - interval '12 minutes' where reference = pg_temp.ref(3);
select is(pg_temp.take(), array[pg_temp.ref(3) || ':-', pg_temp.ref(2) || ':42'],
  'after the lease, rows tried longest ago come first');
update feedback.erasures set attempted_at = null;
update kernel.config set value = '2' where key = 'feedback.erase_batch';
select is(cardinality(pg_temp.take()), 2, 'a take holds at most feedback.erase_batch rows');
update kernel.config set value = '0' where key = 'feedback.erase_batch';
select is(cardinality(pg_temp.take()), 1, 'a batch under one is raised to one');
update kernel.config set value = '25' where key = 'feedback.erase_batch';
update feedback.erasures set attempted_at = null;

-- Recording outcomes ---------------------------------------------------------------------

select is(pg_temp.as_service(format(
  'select api.record_feedback_erasure(%s, ''erased'', null)',
  (select erasure_id from feedback.erasures where reference = pg_temp.ref(1)))), 'ok',
  'the server records an erased issue');
select is(
  (select x.outcome || ':' || (x.done_at = now()) || ':' || coalesce(x.last_error, '-') || ':' || x.attempts
   from feedback.erasures x where reference = pg_temp.ref(1)),
  'erased:true:-:1', 'the row is finished, its try counted');
select is(pg_temp.as_service(format(
  'select api.record_feedback_erasure(%s, null, ''provider_config:401'')',
  (select erasure_id from feedback.erasures where reference = pg_temp.ref(2)))), 'ok',
  'the server records a failure');
select is(
  (select coalesce(x.outcome, '-') || ':' || (x.done_at is null) || ':' || x.last_error || ':' || x.attempts
   from feedback.erasures x where reference = pg_temp.ref(2)),
  '-:true:provider_config:401:1', 'a failure keeps the row for the next run, with its code and try');
select is(pg_temp.as_service(format(
  'select api.record_feedback_erasure(%s, null, ''timeout'')',
  (select erasure_id from feedback.erasures where reference = pg_temp.ref(1)))), 'ok',
  'a failure recorded for a finished row is ignored');
select is((select outcome || ':' || coalesce(last_error, '-') || ':' || attempts from feedback.erasures
           where reference = pg_temp.ref(1)), 'erased:-:1', 'the finished row stays finished');
select is(pg_temp.take(), array[pg_temp.ref(2) || ':42', pg_temp.ref(3) || ':-'],
  'finished rows are never taken');
select is(pg_temp.as_service(format(
  'select api.record_feedback_erasure(%s, ''gone'', null)',
  (select erasure_id from feedback.erasures where reference = pg_temp.ref(2)))), 'ok',
  'an issue GitHub no longer has is finished as gone');
select is((select outcome || ':' || coalesce(last_error, '-') from feedback.erasures
           where reference = pg_temp.ref(2)), 'gone:-', 'and its old error is cleared');

select is(pg_temp.as_service('select api.record_feedback_erasure(1, ''erased'', ''timeout'')'),
  'kv:invalid', 'an outcome and an error together are refused (kv:invalid)');
select is(pg_temp.as_service('select api.record_feedback_erasure(1, null, null)'),
  'kv:invalid', 'neither is refused (kv:invalid)');
select is(pg_temp.as_service('select api.record_feedback_erasure(1, ''deleted'', null)'),
  'kv:invalid', 'an unknown outcome is refused (kv:invalid)');
select is(pg_temp.as_service('select api.record_feedback_erasure(1, null, ''It failed: see body'')'),
  'kv:invalid', 'an error that is not a code is refused, so no text is kept (kv:invalid)');
select is(pg_temp.as_service('select api.record_feedback_erasure(null, ''erased'', null)'),
  'kv:invalid', 'no erasure is refused (kv:invalid)');
select is(pg_temp.as_service('select api.record_feedback_erasure(999999, ''erased'', null)'),
  'kv:not_found', 'an unknown erasure is refused (kv:not_found)');

-- Retention ------------------------------------------------------------------------------

update feedback.erasures set done_at = now() - interval '31 days' where reference = pg_temp.ref(1);
update feedback.erasures set done_at = now() - interval '29 days' where reference = pg_temp.ref(2);
select ok(feedback.prune_tick() is not null, 'the prune runs');
select is(array(select reference from feedback.erasures order by reference),
  array[pg_temp.ref(2), pg_temp.ref(3)],
  'a row finished more than 30 days ago is deleted; a newer one and an undone one stay');
select is(
  (select (r.stats ->> 'erasures_deleted') || ':' || (r.stats ->> 'erasure_keep_days')
   from kernel.job_runs r where r.job = 'feedback_prune' order by r.id desc limit 1),
  '1:30', 'the prune counts the erasures it deleted');

-- The schedule and the health check ------------------------------------------------------

select ok(feedback.erase_tick() is null, 'without the Vault secrets the tick posts nothing');
select case
  when to_regclass('cron.job') is null then skip('pg_cron is not installed here (CI has it)', 1)
  else is((select schedule || ' ' || command from cron.job where jobname = 'kv-feedback-erase'),
          '10 9,21 * * * select feedback.erase_tick()', 'the erase runs at 09:10 and 21:10 UTC')
end;
select is(
  array(select e.key || ':' || e.kind || ':' || e.subject || ':' || coalesce(e.cron_job, '-') || ':'
               || e.level || ':' || extract(epoch from e.warn_after)::int || ':'
               || extract(epoch from e.fail_after)::int || ':' || e.runbook
        from ops.expectations e where e.key in ('job_feedback_erase', 'feedback_unerased')
        order by 1),
  array['feedback_unerased:queue:feedback.erasures:-:ticket:93600:172800:docs/runbook/feedback.md',
        'job_feedback_erase:job:feedback-erase:kv-feedback-erase:ticket:46800:57600:docs/runbook/job-failure.md'],
  'the job (twice a day: warns at 13 hours, fails at 16) and the queue (warns at 26 hours, fails at 2 days) are declared');

select is(pg_temp.unerased(), 'pass:ticket:0:oldest_unerased_seconds', 'a fresh queue passes');
update feedback.erasures set queued_at = now() - interval '27 hours' where reference = pg_temp.ref(3);
select is(pg_temp.unerased(), 'warn:ticket:1:oldest_unerased_seconds',
  'an item waiting 27 hours warns');
update feedback.erasures set queued_at = now() - interval '49 hours' where reference = pg_temp.ref(3);
select is(pg_temp.unerased(), 'fail:ticket:1:oldest_unerased_seconds',
  'an item waiting more than 2 days fails, at ticket level');
update feedback.erasures set queued_at = now() - interval '49 hours', done_at = null, outcome = null
where reference = pg_temp.ref(2);
update feedback.erasures set outcome = 'not_filed', done_at = now() where reference = pg_temp.ref(3);
select is(pg_temp.unerased(), 'fail:ticket:1:oldest_unerased_seconds',
  'only undone rows count');
update feedback.erasures set outcome = 'erased', done_at = now();
select is(pg_temp.unerased(), 'pass:ticket:0:oldest_unerased_seconds', 'everything erased passes');

-- Accounts deleted outside the purge ------------------------------------------------------

-- A stale invite-step account that sent an item: identity.cleanup_pending deletes
-- its sign-in, and its rows go by cascade.
select tests.make_account() as id \gset p_
select identity.advance(:'p_id', 'age_adult');
select is((select access_state from identity.accounts where account_id = :'p_id'), 'pending_invite',
  'an invite-step account');
update identity.accounts set state_changed_at = now() - interval '8 days' where account_id = :'p_id';
insert into feedback.submissions (idempotency_key, account_id, kind, reference, state,
  issue_number, sent_at, created_at)
values (gen_random_uuid(), :'p_id', 'problem', pg_temp.ref(10), 'sent', 50, now(), '2026-12-02T08:00:00Z');
select ok(identity.cleanup_pending() >= 1, 'the cleanup deletes the stale account');
select is(
  (select x.issue_number || ':' || x.since || ':' || (x.done_at is null) from feedback.erasures x
   where x.reference = pg_temp.ref(10)),
  '50:' || '2026-12-02T08:00:00Z'::timestamptz || ':true',
  'its item is queued for erasure, with its issue and admission time');

-- A member deleted straight from auth.users (as the dashboard does).
select tests.make_member('fb-erase-d@example.test') as id \gset d_
insert into feedback.submissions (idempotency_key, account_id, kind, reference)
values (gen_random_uuid(), :'d_id', 'idea', pg_temp.ref(11));
delete from auth.users where id = :'d_id';
select is(
  (select coalesce(x.issue_number::text, '-') || ':' || count(*) over () from feedback.erasures x
   where x.reference = pg_temp.ref(11)),
  '-:1', 'a member deleted from auth.users has its pending item queued once');

-- A visitor's row deleted by hand is not queued.
delete from feedback.submissions where reference = pg_temp.ref(5);
select ok(not exists (select from feedback.erasures where reference = pg_temp.ref(5)),
  'a visitor''s item is never queued');

-- Items pruned for age keep a link ----------------------------------------------------------

-- Member e: an old item with an issue, an old pending one, a recent one; member f
-- an old item with an issue; a visitor an old item with an issue.
select tests.make_member('fb-erase-e@example.test') as id \gset e_
select tests.make_member('fb-erase-f@example.test') as id \gset f_
insert into feedback.submissions (idempotency_key, account_id, kind, reference, state,
  issue_number, sent_at, created_at)
values
  (gen_random_uuid(), :'e_id', 'problem', pg_temp.ref(20), 'sent', 60, now(), '2025-01-02T10:00:00Z'),
  (gen_random_uuid(), :'e_id', 'problem', pg_temp.ref(21), 'sent', 61, now(), now() - interval '10 days'),
  (gen_random_uuid(), :'f_id', 'idea', pg_temp.ref(23), 'sent', 63, now(), now() - interval '400 days');
insert into feedback.submissions (idempotency_key, account_id, kind, reference, created_at)
values (gen_random_uuid(), :'e_id', 'idea', pg_temp.ref(22), now() - interval '400 days');
insert into feedback.submissions (idempotency_key, device_hash, kind, reference, state, issue_number,
  sent_at, created_at)
values (gen_random_uuid(), pg_temp.hash('device2'), 'problem', pg_temp.ref(24), 'sent', 64, now(),
        now() - interval '400 days');
select count(*) as n from feedback.erasures \gset before_

select ok(feedback.prune_tick() is not null, 'the prune runs');
select is(
  array(select s.reference from feedback.submissions s
        where s.reference in (pg_temp.ref(20), pg_temp.ref(21), pg_temp.ref(22), pg_temp.ref(23),
                              pg_temp.ref(24))),
  array[pg_temp.ref(21)], 'the items past feedback.keep_days are deleted');
select is(
  array(select l.reference || ':' || l.issue_number || ':' || (l.account_id = :'e_id')
        from feedback.issue_links l order by l.reference),
  array[pg_temp.ref(20) || ':60:true', pg_temp.ref(23) || ':63:false'],
  'members'' items with an issue leave a link; a pending item and a visitor''s leave none');
select is((select admitted_at from feedback.issue_links where reference = pg_temp.ref(20)),
  '2025-01-02T10:00:00Z'::timestamptz, 'the link keeps the admission time');
select is((select count(*) from feedback.erasures), :'before_n'::bigint,
  'the prune queues no erasure');
select is(
  (select (r.stats ->> 'issues_linked') || ':' || (r.stats ->> 'rows_deleted')
   from kernel.job_runs r where r.job = 'feedback_prune' order by r.id desc limit 1),
  '2:4', 'the prune counts the links it kept');
select is(current_setting('kv.feedback_pruning', true), 'off',
  'the prune leaves the skip switch off');

-- The account purge queues the link and the account's live items.
select identity.request_deletion(:'e_id');
update identity.accounts set purge_at = now() - interval '1 minute' where account_id = :'e_id';
select lives_ok(format('select kernel.purge_account(%L)', :'e_id'), 'member e is purged');
select is(
  array(select x.reference || ':' || coalesce(x.issue_number::text, '-') || ':' || x.since
        from feedback.erasures x where x.reference in (pg_temp.ref(20), pg_temp.ref(21))
        order by x.reference),
  array[pg_temp.ref(20) || ':60:' || '2025-01-02T10:00:00Z'::timestamptz,
        pg_temp.ref(21) || ':61:' || (now() - interval '10 days')],
  'the purge queues the pruned item''s link and the live item, each once');
select ok(not exists (select from feedback.issue_links where account_id = :'e_id'),
  'and deletes the link');

-- Member f deleted from auth.users: its link goes by cascade and is queued.
delete from auth.users where id = :'f_id';
select is(
  (select x.issue_number || ':' || count(*) over () from feedback.erasures x
   where x.reference = pg_temp.ref(23)),
  '63:1', 'a link whose account is deleted any other way is queued');
select ok(not exists (select from feedback.issue_links), 'no link outlives its account');
select ok(not exists (select from feedback.erasures where reference = pg_temp.ref(24)),
  'a visitor''s pruned item is never queued');

select * from finish();
rollback;

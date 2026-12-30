-- FB4: member codes, the purge step, the prune job, the unsent-feedback check and
-- the owner's lookups (0080). A member code (M- and five characters) is made the
-- first time a member's problem is admitted and reused after; ideas and visitors
-- carry none, and feedback.attach_member_code off makes and returns none. The
-- account purge removes codes and items at step 85; feedback.prune_tick() clears
-- reply addresses, IP hashes and screenshot lists and deletes old rows at their
-- configured ages. None of the new functions is open to an API role.
begin;
select plan(54);
-- 0169 turned member codes off, since a public issue carries none. They still work when on.
update kernel.config set value = 'true' where key = 'feedback.attach_member_code';

-- Runs api.admit_feedback as service_role; the result, or {"error": message}.
create function pg_temp.admit(
  key uuid, account uuid, device text default null, ip text default null,
  kind text default 'problem', crash boolean default false)
returns jsonb
language plpgsql as $$
declare
  r jsonb;
begin
  perform tests.set_service();
  r := api.admit_feedback(key, account, device, ip, kind, null, crash, false, null, '{}');
  perform tests.reset_role();
  return r;
exception when others then
  perform tests.reset_role();
  return jsonb_build_object('error', sqlerrm);
end $$;

create function pg_temp.hash(s text) returns text
language sql as $$ select encode(extensions.digest(s, 'sha256'), 'hex') $$;

-- A valid reference for rows the test inserts itself: n written in base 31.
create function pg_temp.ref(n integer) returns text
language sql as $$
  select overlay(string_agg(substr('23456789ABCDEFGHJKMNPQRSTUVWXYZ',
                                   1 + ((n::bigint / (31::bigint ^ (5 - i))::bigint) % 31)::integer, 1),
                            '' order by i) placing '-' from 4 for 0)
  from generate_series(0, 5) i
$$;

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

-- The feedback_unsent health check, as status:level:items:detail.
create function pg_temp.unsent() returns text
language plpgsql as $$
declare
  out text;
begin
  perform tests.set_service();
  select h.status || ':' || h.level || ':' || h.items || ':' || h.detail into out
  from api.health_checks() h where h.check_key = 'feedback_unsent';
  perform tests.reset_role();
  return out;
end $$;

select tests.make_member('fb4-a@example.test') as id \gset a_
select tests.make_member('fb4-b@example.test') as id \gset b_
select tests.make_member('fb4-c@example.test') as id \gset c_

-- Shape and privileges -----------------------------------------------------------------

select ok((select relrowsecurity from pg_class where oid = 'feedback.member_codes'::regclass),
  'RLS is on for feedback.member_codes');
select is(
  array(select distinct grantee::text from information_schema.role_table_grants
        where table_schema = 'feedback' and table_name = 'member_codes'
          and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC') order by 1),
  '{}'::text[], 'no API role holds a grant on the member codes table');
select is(
  array(select f || ' by ' || r
        from unnest(array['feedback.member_code_for(uuid)', 'feedback.new_member_code()',
                          'feedback.purge_account(uuid)', 'feedback.prune_tick()',
                          'feedback.contact_for(text)', 'feedback.screenshots_for(text)',
                          'feedback.admit_feedback(uuid,uuid,text,text,text,text,boolean,boolean,text,uuid[])',
                          'feedback.answer(feedback.submissions,boolean)']) f
        cross join unnest(array['public', 'anon', 'authenticated', 'service_role']) r
        where (r = 'public' and exists (
                 select from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                 where p.oid = f::regprocedure and x.grantee = 0 and x.privilege_type = 'EXECUTE'))
           or (r <> 'public' and has_function_privilege(r, f::regprocedure, 'execute'))
        order by 1),
  '{}'::text[], 'no new or changed feedback function is executable by PUBLIC or an API role');
select ok(not pg_temp.can_run('service', 'select feedback.prune_tick()'), 'the server cannot prune');
select ok(not pg_temp.can_run('member', format('select feedback.member_code_for(%L)', :'a_id')),
  'a member cannot make a code');
select ok(not pg_temp.can_run('service', 'select feedback.contact_for(''AAA-AAA'')'),
  'the server cannot look up a contact address');
select is(
  array(select object from tests.invariant_violations() where object ~ 'feedback' order by 1),
  '{}'::text[], 'the feedback functions and tables break no structural rule');

-- Member codes -------------------------------------------------------------------------

select feedback.member_code_for(:'a_id') as code \gset a_
select matches(:'a_code'::text, '^M-[23456789A-HJKMNP-Z]{5}$',
  'a member code is M- and five characters from the alphabet without 0, 1, I, L or O');
select is(feedback.member_code_for(:'a_id'), :'a_code', 'the same account gets the same code');
select is((select count(*)::integer from feedback.member_codes where account_id = :'a_id'), 1,
  'one row per account');
select isnt(feedback.member_code_for(:'b_id'), :'a_code', 'another account gets another code');
select is(feedback.member_code_for(null), null::text, 'no account, no code');
select throws_ok(format($$insert into feedback.member_codes (account_id, code) values (%L, %L)$$,
                        :'c_id', :'a_code'),
  '23505', null, 'a code is unique');

create temp table many as
select tests.make_account() as account_id from generate_series(1, 300);
select is(
  (select count(distinct feedback.member_code_for(m.account_id))::integer from many m), 300,
  'three hundred accounts get three hundred codes');

update kernel.config set value = 'false' where key = 'feedback.attach_member_code';
select is(feedback.member_code_for(:'c_id'), null::text, 'with attach_member_code off, no code is made');
select is((select count(*)::integer from feedback.member_codes where account_id = :'c_id'), 0,
  'and no row is written');
select is(feedback.member_code_for(:'a_id'), null::text, 'nor is an existing code returned');
select ok(pg_temp.admit(gen_random_uuid(), :'c_id') @> '{"member_code": null}',
  'a problem admitted with attach_member_code off carries no code');
select is((select count(*)::integer from feedback.member_codes where account_id = :'c_id'), 0,
  'and makes no code');
update kernel.config set value = 'true' where key = 'feedback.attach_member_code';

-- Admitting fills the code -------------------------------------------------------------

select gen_random_uuid() as k \gset p1_
select pg_temp.admit(:'p1_k', :'a_id') as r \gset p1_
select is(:'p1_r'::jsonb ->> 'member_code', :'a_code', 'a member''s problem carries their code');
update feedback.submissions set attempted_at = now() - interval '61 seconds' where idempotency_key = :'p1_k';
select is(pg_temp.admit(:'p1_k', :'a_id') ->> 'member_code', :'a_code',
  'a retry of it carries the same code');
select ok(pg_temp.admit(gen_random_uuid(), :'a_id', crash => true) @> jsonb_build_object(
            'member_code', :'a_code'), 'so does a crash item');
select ok(pg_temp.admit(gen_random_uuid(), :'a_id', kind => 'idea') @> '{"member_code": null}',
  'an idea carries no member code');
select ok(pg_temp.admit(gen_random_uuid(), :'c_id') ->> 'member_code' ~ '^M-',
  'a member''s first problem makes their code');
select is(pg_temp.admit(gen_random_uuid(), :'c_id') ->> 'member_code',
  (select code from feedback.member_codes where account_id = :'c_id'),
  'and the next one reuses it');
select ok(pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('fb4-device'), pg_temp.hash('fb4-ip'))
          @> '{"member_code": null, "state": "pending"}',
  'a visitor''s problem carries no member code');

-- The owner's lookups ------------------------------------------------------------------

insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select x.id, :'b_id', 'post', 'posts', :'b_id' || '/' || x.id::text, 10, 10, 100
from (values ('00000000-0000-4000-8000-000000000002'::uuid),
             ('00000000-0000-4000-8000-000000000001'::uuid)) as x (id);
insert into feedback.submissions (idempotency_key, account_id, device_hash, ip_hash, kind, reference,
  allow_email, reply_email, screenshot_media_ids)
values
  (gen_random_uuid(), :'b_id', null, null, 'problem', pg_temp.ref(1), true, null,
   array['00000000-0000-4000-8000-000000000002', gen_random_uuid(),
         '00000000-0000-4000-8000-000000000001']::uuid[]),
  (gen_random_uuid(), :'a_id', null, null, 'problem', pg_temp.ref(2), false, null, '{}'),
  (gen_random_uuid(), null, pg_temp.hash('d-3'), pg_temp.hash('i-3'), 'idea', pg_temp.ref(3), false,
   'visitor@example.test', '{}'),
  (gen_random_uuid(), null, pg_temp.hash('d-4'), pg_temp.hash('i-4'), 'idea', pg_temp.ref(4), false,
   null, '{}');

select is(feedback.contact_for(pg_temp.ref(1)), 'fb4-b@example.test',
  'a member who allowed email: the account''s address from auth.users');
select is(feedback.contact_for(lower(' ' || pg_temp.ref(1) || ' ')), 'fb4-b@example.test',
  'the reference is read in any case, with spaces trimmed');
select is(feedback.contact_for(pg_temp.ref(2)), null::text, 'a member who did not allow email: null');
select is(feedback.contact_for(pg_temp.ref(3)), 'visitor@example.test',
  'a visitor: the reply address they gave');
select is(feedback.contact_for(pg_temp.ref(4)), null::text, 'a visitor who gave none: null');
select is(feedback.contact_for('ZZZ-ZZZ'), null::text, 'an unknown reference: null');

select is(
  array(select s.bucket || ':' || s.path from feedback.screenshots_for(pg_temp.ref(1)) s),
  array['posts:' || :'b_id' || '/00000000-0000-4000-8000-000000000002',
        'posts:' || :'b_id' || '/00000000-0000-4000-8000-000000000001'],
  'screenshots_for gives each screenshot''s bucket and path in the item''s order, skipping one gone');
select is((select count(*)::integer from feedback.screenshots_for(pg_temp.ref(3))), 0,
  'an item without screenshots has none');
select is((select count(*)::integer from feedback.screenshots_for('ZZZ-ZZZ')), 0,
  'an unknown reference has none');

-- The purge step -----------------------------------------------------------------------

select is(
  (select s.sort || ':' || s.module from kernel.purge_steps s
   where s.fn = 'feedback.purge_account(uuid)'::regprocedure),
  '85:feedback', 'feedback.purge_account is purge step 85');
select ok(
  (select sort from kernel.purge_steps where fn = 'moderation.purge_account(uuid)'::regprocedure) < 85
  and (select sort from kernel.purge_steps where fn = 'media.purge_account(uuid)'::regprocedure) > 85,
  'after moderation and before media, which then drops the media rows');
select lives_ok(format('select feedback.purge_account(%L)', :'b_id'), 'the step runs');
select is(
  (select count(*)::integer from feedback.submissions where account_id = :'b_id')
  + (select count(*)::integer from feedback.member_codes where account_id = :'b_id'), 0,
  'the account''s items and code are gone');
select ok((select count(*) from feedback.submissions where account_id = :'a_id') > 0
      and exists (select from feedback.member_codes where account_id = :'a_id')
      and exists (select from feedback.submissions where reference = pg_temp.ref(3)),
  'other members'' and visitors'' items and codes stay');
select lives_ok(format('select feedback.purge_account(%L)', :'b_id'), 'running it again is safe');

-- The unsent-feedback check -------------------------------------------------------------

select is(
  (select e.kind || ':' || e.subject || ':' || e.level || ':' || extract(epoch from e.warn_after)::int
          || ':' || extract(epoch from e.fail_after)::int || ':' || e.runbook
   from ops.expectations e where e.key = 'feedback_unsent'),
  'queue:feedback.submissions:ticket:600:3600:docs/runbook/feedback.md',
  'the unsent-feedback queue is declared: warn 10 minutes, fail 1 hour');
delete from feedback.submissions;
select is(pg_temp.unsent(), 'pass:ticket:0:oldest_pending_seconds', 'nothing waiting passes');
insert into feedback.submissions (idempotency_key, account_id, kind, reference, created_at)
values (gen_random_uuid(), :'a_id', 'problem', pg_temp.ref(10), now() - interval '5 minutes');
select is(pg_temp.unsent(), 'pass:ticket:0:oldest_pending_seconds', 'an item pending 5 minutes passes');
insert into feedback.submissions (idempotency_key, account_id, kind, reference, created_at)
values (gen_random_uuid(), :'a_id', 'problem', pg_temp.ref(11), now() - interval '11 minutes');
select is(pg_temp.unsent(), 'warn:ticket:1:oldest_pending_seconds', 'an item pending 11 minutes warns');
insert into feedback.submissions (idempotency_key, account_id, kind, reference, created_at,
  state, issue_number, sent_at)
values (gen_random_uuid(), :'a_id', 'problem', pg_temp.ref(12), now() - interval '3 hours',
  'sent', 7, now() - interval '3 hours');
select is(pg_temp.unsent(), 'warn:ticket:1:oldest_pending_seconds', 'a sent item is not counted');
update feedback.submissions set created_at = now() - interval '61 minutes' where reference = pg_temp.ref(11);
select is(pg_temp.unsent(), 'fail:ticket:1:oldest_pending_seconds', 'an item pending 61 minutes fails');

-- The prune job ------------------------------------------------------------------------

select is(
  (select e.subject || ':' || e.cron_job || ':' || e.level || ':' || e.watched || ':' || e.runbook
   from ops.expectations e where e.key = 'job_feedback_prune'),
  'feedback_prune:kv-feedback-prune:ticket:true:docs/runbook/job-failure.md',
  'the prune job has its expectation row');

delete from feedback.submissions;
delete from kernel.job_runs where job = 'feedback_prune';
-- Each age a minute inside and a minute outside its edge: reply addresses 90 days,
-- IP hashes 2 days, screenshot lists 180 days, rows 365 days.
insert into feedback.submissions (idempotency_key, account_id, device_hash, ip_hash, kind, reference,
  reply_email, screenshot_media_ids, created_at)
values
  (gen_random_uuid(), null, pg_temp.hash('p1'), pg_temp.hash('ip'), 'idea', pg_temp.ref(21),
   'in@example.test', '{}', now() - interval '2 days' + interval '1 minute'),
  (gen_random_uuid(), null, pg_temp.hash('p2'), pg_temp.hash('ip'), 'idea', pg_temp.ref(22),
   'in@example.test', '{}', now() - interval '2 days' - interval '1 minute'),
  (gen_random_uuid(), null, pg_temp.hash('p3'), pg_temp.hash('ip'), 'idea', pg_temp.ref(23),
   'in@example.test', '{}', now() - interval '90 days' + interval '1 minute'),
  (gen_random_uuid(), null, pg_temp.hash('p4'), pg_temp.hash('ip'), 'idea', pg_temp.ref(24),
   'out@example.test', '{}', now() - interval '90 days' - interval '1 minute'),
  (gen_random_uuid(), :'a_id', null, null, 'problem', pg_temp.ref(25),
   null, array[gen_random_uuid()], now() - interval '180 days' + interval '1 minute'),
  (gen_random_uuid(), :'a_id', null, null, 'problem', pg_temp.ref(26),
   null, array[gen_random_uuid(), gen_random_uuid()], now() - interval '180 days' - interval '1 minute'),
  (gen_random_uuid(), :'a_id', null, null, 'problem', pg_temp.ref(27),
   null, '{}', now() - interval '365 days' + interval '1 minute'),
  (gen_random_uuid(), null, pg_temp.hash('p8'), pg_temp.hash('ip'), 'idea', pg_temp.ref(28),
   'gone@example.test', '{}', now() - interval '365 days' - interval '1 minute');

select ok(feedback.prune_tick() is not null, 'the prune runs');
select is(
  array(select s.reference || ':' || (s.ip_hash is not null) || ':' || coalesce(s.reply_email, '-')
               || ':' || cardinality(s.screenshot_media_ids)
        from feedback.submissions s order by s.created_at desc),
  array[pg_temp.ref(21) || ':true:in@example.test:0', pg_temp.ref(22) || ':false:in@example.test:0',
        pg_temp.ref(23) || ':false:in@example.test:0', pg_temp.ref(24) || ':false:-:0',
        pg_temp.ref(25) || ':false:-:1', pg_temp.ref(26) || ':false:-:0',
        pg_temp.ref(27) || ':false:-:0'],
  'each field is cleared just past its age and kept just inside it; rows past a year are deleted');
select is(
  (select r.status || ':' || (r.stats ->> 'rows_deleted') || ':' || (r.stats ->> 'reply_emails_cleared')
          || ':' || (r.stats ->> 'ip_hashes_cleared') || ':' || (r.stats ->> 'screenshot_lists_emptied')
   from kernel.job_runs r where r.job = 'feedback_prune'),
  'ok:1:1:3:1', 'it records its run as feedback_prune with what it cleared and deleted');
select ok(feedback.prune_tick() is not null, 'it can run again');
select is(
  (select (r.stats ->> 'rows_deleted')::int + (r.stats ->> 'reply_emails_cleared')::int
          + (r.stats ->> 'ip_hashes_cleared')::int + (r.stats ->> 'screenshot_lists_emptied')::int
   from kernel.job_runs r where r.job = 'feedback_prune' order by r.id desc limit 1),
  0, 'and then clears nothing more');

-- A length under one day is raised to one day, so a typo cannot clear today's items.
update kernel.config set value = '0'
where key in ('feedback.keep_days', 'feedback.reply_email_keep_days', 'feedback.screenshot_keep_days');
insert into feedback.submissions (idempotency_key, account_id, device_hash, ip_hash, kind, reference,
  reply_email, created_at)
values (gen_random_uuid(), null, pg_temp.hash('p9'), pg_temp.hash('ip'), 'idea', pg_temp.ref(29),
  'today@example.test', now() - interval '1 hour');
select feedback.prune_tick();
select is((select reply_email from feedback.submissions where reference = pg_temp.ref(29)),
  'today@example.test', 'a keep of 0 days still keeps an hour-old item and its reply address');

select * from finish();
rollback;

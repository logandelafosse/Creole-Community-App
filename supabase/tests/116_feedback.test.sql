-- FB3: the feedback schema (0079). Help and feedback items are admitted by
-- api.admit_feedback (service role, for the send-feedback function) against
-- the kernel.config limits, marked sent by api.record_feedback_issue, and read
-- back through api.feedback_quota (members) and api.feedback_settings (anyone).
-- The member's text never reaches the database: no column holds it.
begin;
select plan(83);

-- Runs api.admit_feedback as service_role; the result, or {"error": message}.
create function pg_temp.admit(
  key uuid, account uuid, device text default null, ip text default null,
  kind text default 'problem', area text default null, crash boolean default false,
  shots uuid[] default '{}', allow_email boolean default false, reply_email text default null)
returns jsonb
language plpgsql as $$
declare
  r jsonb;
begin
  perform tests.set_service();
  r := api.admit_feedback(key, account, device, ip, kind, area, crash, allow_email, reply_email, shots);
  perform tests.reset_role();
  return r;
exception when others then
  perform tests.reset_role();
  return jsonb_build_object('error', sqlerrm);
end $$;

create function pg_temp.err(r jsonb) returns text
language sql as $$ select r ->> 'error' $$;

-- Runs sql as the given role ('anon', 'service', or a member's account id).
create function pg_temp.as_role(who text, sql text) returns text
language plpgsql as $$
declare
  out text;
begin
  if who = 'anon' then perform tests.set_anon();
  elsif who = 'service' then perform tests.set_service();
  else perform tests.set_member(who::uuid);
  end if;
  execute sql into out;
  perform tests.reset_role();
  return coalesce(nullif(out, ''), 'ok');
exception when others then
  perform tests.reset_role();
  return sqlstate || ' ' || sqlerrm;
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

-- Runs sql as an authenticated token that names no account.
create function pg_temp.no_account(sql text) returns text
language plpgsql as $$
begin
  perform tests.reset_role();
  perform set_config('request.jwt.claims', '{"role": "authenticated"}', true);
  execute 'set local role authenticated';
  execute sql;
  perform tests.reset_role();
  return 'ok';
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- Midnight in a time zone, today or `ahead` days on, as a timestamptz.
create function pg_temp.day_start(zone text, ahead integer default 0) returns timestamptz
language sql as $$
  select (date_trunc('day', now() at time zone zone) + make_interval(days => ahead)) at time zone zone
$$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset c_
select tests.make_member() as id \gset e_
select tests.make_account() as id \gset minor_
select identity.advance(:'minor_id', 'age_minor') as _ \gset

-- Shape and privileges -----------------------------------------------------------------

select ok((select relrowsecurity from pg_class where oid = 'feedback.submissions'::regclass),
  'RLS is on for feedback.submissions');
select is(
  array(select distinct grantee::text from information_schema.role_table_grants
        where table_schema = 'feedback' and table_name = 'submissions'
          and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC') order by 1),
  '{}'::text[], 'no API role holds a grant on the submissions table');
select is((select count(*)::integer from pg_policies where schemaname = 'feedback'), 0,
  'the feedback tables have no policies: only the functions reach them');
select is(
  array(select column_name::text from information_schema.columns
        where table_schema = 'feedback' and table_name = 'submissions'
          and column_name ~ '(text|body|message|detail|title)'),
  '{}'::text[], 'no column holds the member''s text');
select ok(has_function_privilege('service_role',
          'api.admit_feedback(uuid,uuid,text,text,text,text,boolean,boolean,text,uuid[])', 'execute')
      and not has_function_privilege('authenticated',
          'api.admit_feedback(uuid,uuid,text,text,text,text,boolean,boolean,text,uuid[])', 'execute')
      and not has_function_privilege('anon',
          'api.admit_feedback(uuid,uuid,text,text,text,text,boolean,boolean,text,uuid[])', 'execute'),
  'only service_role runs api.admit_feedback');
select ok(has_function_privilege('service_role', 'api.record_feedback_issue(uuid,integer)', 'execute')
      and not has_function_privilege('authenticated', 'api.record_feedback_issue(uuid,integer)', 'execute')
      and not has_function_privilege('anon', 'api.record_feedback_issue(uuid,integer)', 'execute'),
  'only service_role runs api.record_feedback_issue');
select ok(has_function_privilege('authenticated', 'api.feedback_quota()', 'execute')
      and not has_function_privilege('anon', 'api.feedback_quota()', 'execute'),
  'members, not visitors, read api.feedback_quota');
select ok(has_function_privilege('anon', 'api.feedback_settings()', 'execute')
      and has_function_privilege('authenticated', 'api.feedback_settings()', 'execute'),
  'visitors and members read api.feedback_settings');
select ok(not has_function_privilege('service_role',
          'feedback.admit_feedback(uuid,uuid,text,text,text,text,boolean,boolean,text,uuid[])', 'execute')
      and not has_function_privilege('service_role', 'feedback.record_feedback_issue(uuid,integer)', 'execute')
      and not has_function_privilege('authenticated', 'feedback.feedback_quota(uuid)', 'execute'),
  'the module functions run only inside the api functions');
select is(
  array(select object from tests.invariant_violations() where object ~ 'feedback' order by 1),
  '{}'::text[], 'the feedback functions and table break no structural rule');
select matches(pg_temp.as_role(:'a_id', 'select count(*)::text from feedback.submissions'),
  '^42501', 'a member cannot read the table directly');

-- A function created in schema feedback is executable by PUBLIC unless its
-- migration revokes it (a per-schema default privilege cannot take that away),
-- so this checks every feedback function, FB4's and later ones included.
select is(
  array(select p.oid::regprocedure::text || ' by ' || r.role
        from pg_proc p cross join unnest(array['anon', 'authenticated', 'service_role']) r(role)
        where p.pronamespace = 'feedback'::regnamespace
          and has_function_privilege(r.role, p.oid, 'execute')
        order by 1),
  '{}'::text[], 'no feedback function is executable by anon, authenticated or service_role');

-- Config ---------------------------------------------------------------------------------

select is(
  (select jsonb_object_agg(key, value) from kernel.config where key like 'feedback.%'),
  '{"feedback.enabled": true, "feedback.visitor_enabled": true,
    "feedback.attach_member_code": false, "feedback.daily_checks": 20, "feedback.screenshots_enabled": true,
    "feedback.daily_limit": 5, "feedback.daily_limit_crash_extra": 2,
    "feedback.visitor_daily_limit": 2, "feedback.visitor_ip_daily_limit": 10,
    "feedback.global_hourly_cap": 60, "feedback.visitor_hourly_cap": 20,
    "feedback.max_text_chars": 2000, "feedback.max_screenshots": 3,
    "feedback.github_timeout_ms": 8000, "feedback.reply_email_keep_days": 90,
    "feedback.screenshot_keep_days": 180, "feedback.keep_days": 365,
    "feedback.erase_batch": 25, "feedback.erasure_keep_days": 30}'::jsonb,
  'the limits are seeded with their placeholder defaults');

-- Settings, for visitors and members ------------------------------------------------------

select is(pg_temp.as_role('anon', 'select row_to_json(s)::text from api.feedback_settings() s')::jsonb,
  '{"enabled": true, "visitor_enabled": true, "attach_member_code": false,
    "screenshots_enabled": true, "max_text_chars": 2000, "max_screenshots": 3,
    "crash_exception": true}'::jsonb,
  'a visitor reads the settings');
update kernel.config set value = '0' where key = 'feedback.daily_limit_crash_extra';
update kernel.config set value = 'false' where key = 'feedback.screenshots_enabled';
select is(pg_temp.as_role(:'a_id',
    'select row_to_json(s)::text from api.feedback_settings() s')::jsonb
    @> '{"crash_exception": false, "screenshots_enabled": false}', true,
  'a member reads them too; a crash extra of 0 turns the crash exception off');
update kernel.config set value = '2' where key = 'feedback.daily_limit_crash_extra';
update kernel.config set value = 'true' where key = 'feedback.screenshots_enabled';

-- One admission at a time ------------------------------------------------------------------

-- Every new admission takes one transaction-level advisory lock, the same for
-- every member and visitor, so parallel sends cannot both pass a shared limit
-- (per IP, per hour). The advisory locks this transaction holds, as key text.
create function pg_temp.advisory_locks() returns text[]
language sql as $$
  select coalesce(array_agg(l.classid::text || ':' || l.objid::text order by 1), '{}')
  from pg_locks l
  where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted
$$;
select tests.make_member() as id \gset lock_
select pg_temp.advisory_locks() as held \gset before_
select ok(pg_temp.admit(gen_random_uuid(), :'lock_id') ? 'reference'
      and pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-lock-1'),
                        pg_temp.hash('ip-lock')) ? 'reference'
      and pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-lock-2'),
                        pg_temp.hash('ip-lock')) ? 'reference',
  'a member and two devices on one IP are admitted');
select is(
  array(select unnest(pg_temp.advisory_locks()) except select unnest(:'before_held'::text[])),
  array(select ((k >> 32) & 4294967295)::text || ':' || (k & 4294967295)::text
        from (select hashtextextended('feedback.admit', 0) as k) x),
  'all three took the one feedback.admit lock, and no lock per sender');
select is(
  (select count(*)::integer from pg_locks l
   where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.mode = 'ExclusiveLock'
     and l.classid = ((hashtextextended('feedback.admit', 0) >> 32) & 4294967295)::text::oid
     and l.objid = (hashtextextended('feedback.admit', 0) & 4294967295)::text::oid),
  1, 'held exclusively to the end of the transaction');

-- The allowed path -------------------------------------------------------------------------

insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select x.id, x.owner, 'feedback', 'feedback', x.owner::text || '/' || x.id::text, 10, 10, 100
from (values (gen_random_uuid(), :'a_id'::uuid), (gen_random_uuid(), :'a_id'::uuid),
             (gen_random_uuid(), :'b_id'::uuid)) as x (id, owner);
select array_agg(media_id order by media_id) as ids from media.media
where owner_account_id = :'a_id' \gset a_media_
select media_id as id from media.media where owner_account_id = :'b_id' \gset b_media_

select gen_random_uuid() as k \gset k1_
select pg_temp.admit(:'k1_k', :'a_id', area => 'events', shots => :'a_media_ids') as r \gset first_
select ok(:'first_r'::jsonb ?& array['submission_id', 'reference', 'state', 'first_try', 'member_code',
                                     'created_at'],
  'admit_feedback returns the row''s id, reference, state, first try, member code and time');
select ok(:'first_r'::jsonb @> '{"state": "pending", "first_try": true}',
  'a new item is pending, on its first try (its member code: 117_feedback_codes_purge)');
select matches(:'first_r'::jsonb ->> 'reference', '^[23456789A-HJKMNP-Z]{3}-[23456789A-HJKMNP-Z]{3}$',
  'the reference is XXX-XXX from the alphabet without 0, 1, I, L or O');
select is(
  (select jsonb_build_object('account', account_id, 'device', device_hash, 'ip', ip_hash, 'kind', kind,
            'area', area, 'crash', crash, 'attempts', attempts, 'shots', screenshot_media_ids)
   from feedback.submissions where idempotency_key = :'k1_k'),
  jsonb_build_object('account', :'a_id'::uuid, 'device', null, 'ip', null, 'kind', 'problem',
    'area', 'events', 'crash', false, 'attempts', 1, 'shots', :'a_media_ids'::uuid[]),
  'the member''s row holds the account, kind, area and screenshots, and no IP hash');

select gen_random_uuid() as k \gset v1_
select pg_temp.admit(:'v1_k', null, pg_temp.hash('device-1'), pg_temp.hash('ip-1'), 'idea',
  allow_email => true, reply_email => 'visitor@example.test') as r \gset visitor_
select ok(:'visitor_r'::jsonb @> '{"state": "pending", "first_try": true}', 'a visitor''s item is admitted');
select is(
  (select jsonb_build_object('account', account_id, 'device', device_hash, 'ip', ip_hash,
            'allow_email', allow_email, 'reply', reply_email)
   from feedback.submissions where idempotency_key = :'v1_k'),
  jsonb_build_object('account', null, 'device', pg_temp.hash('device-1'), 'ip', pg_temp.hash('ip-1'),
    'allow_email', false, 'reply', 'visitor@example.test'),
  'the visitor''s row holds the device and IP hashes and the reply address; allow_email is a member''s');

-- Same key, same row ----------------------------------------------------------------------

-- Past the 60-second in-flight window (0082; 119_feedback_in_flight.test.sql).
update feedback.submissions set attempted_at = now() - interval '61 seconds' where idempotency_key = :'k1_k';
select pg_temp.admit(:'k1_k', :'a_id', area => 'events', shots => :'a_media_ids') as r \gset again_
select is(
  jsonb_build_array(:'again_r'::jsonb -> 'submission_id', :'again_r'::jsonb -> 'reference',
    :'again_r'::jsonb -> 'first_try', :'again_r'::jsonb -> 'state'),
  jsonb_build_array(:'first_r'::jsonb -> 'submission_id', :'first_r'::jsonb -> 'reference',
    'false'::jsonb, '"pending"'::jsonb),
  'the same key returns the same row and reference, not on its first try');
select is((select attempts from feedback.submissions where idempotency_key = :'k1_k'), 2,
  'a retry of a pending item adds one to attempts');
select is((select count(*)::integer from feedback.submissions where idempotency_key = :'k1_k'), 1,
  'and makes no second row');
select is(pg_temp.err(pg_temp.admit(:'k1_k', :'b_id')), 'kv:forbidden',
  'a key that belongs to another account is kv:forbidden');
select is(pg_temp.err(pg_temp.admit(:'k1_k', null, pg_temp.hash('device-1'), pg_temp.hash('ip-1'))),
  'kv:forbidden', 'an account''s key sent by a device is kv:forbidden');
select is(pg_temp.err(pg_temp.admit(:'v1_k', null, pg_temp.hash('device-2'), pg_temp.hash('ip-1'))),
  'kv:forbidden', 'a device''s key sent by another device is kv:forbidden');

-- Marking an item sent ----------------------------------------------------------------------

select is(pg_temp.as_role('service', format('select api.record_feedback_issue(%L, 41)::text',
    :'first_r'::jsonb ->> 'submission_id')), 'ok', 'record_feedback_issue marks the item');
select is(
  (select jsonb_build_object('state', state, 'issue', issue_number, 'sent', sent_at is not null)
   from feedback.submissions where idempotency_key = :'k1_k'),
  '{"state": "sent", "issue": 41, "sent": true}'::jsonb, 'the item is sent with its issue number');
select is(pg_temp.as_role('service', format('select api.record_feedback_issue(%L, 99)::text',
    :'first_r'::jsonb ->> 'submission_id')), 'ok', 'recording it twice is not an error');
select is((select issue_number from feedback.submissions where idempotency_key = :'k1_k'), 41,
  'and changes nothing: the first issue number stays');
select matches(pg_temp.as_role('service', format('select api.record_feedback_issue(%L, 1)::text',
    gen_random_uuid())), 'kv:not_found', 'record_feedback_issue on an unknown item is kv:not_found');
select matches(pg_temp.as_role('service', format('select api.record_feedback_issue(%L, 0)::text',
    :'visitor_r'::jsonb ->> 'submission_id')), 'kv:invalid',
  'record_feedback_issue with an issue number below 1 is kv:invalid');

select pg_temp.admit(:'k1_k', :'a_id') as r \gset sent_
select ok(:'sent_r'::jsonb @> jsonb_build_object('state', 'sent', 'first_try', false,
            'reference', :'first_r'::jsonb ->> 'reference'),
  'a sent item''s key returns it as sent');
select is((select attempts from feedback.submissions where idempotency_key = :'k1_k'), 2,
  'without counting another attempt');

-- Refusals ----------------------------------------------------------------------------------

select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id', kind => 'praise')), 'kv:invalid',
  'an unknown kind is kv:invalid');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id', area => 'kitchen')), 'kv:invalid',
  'an unknown area is kv:invalid');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id', kind => 'idea', crash => true)),
  'kv:invalid', 'an idea marked as a crash is kv:invalid');
select is(pg_temp.err(pg_temp.admit(null, :'a_id')), 'kv:invalid', 'no key is kv:invalid');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), null)), 'kv:invalid',
  'neither an account nor a device is kv:invalid');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id', pg_temp.hash('device-1'),
    pg_temp.hash('ip-1'))), 'kv:invalid', 'both an account and a device is kv:invalid');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), null, 'not-a-hash', pg_temp.hash('ip-1'))),
  'kv:invalid', 'a device hash that is not a SHA-256 is kv:invalid');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-3'))), 'kv:invalid',
  'a visitor without an IP hash is kv:invalid');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-3'),
    pg_temp.hash('ip-1'), shots => array[:'b_media_id']::uuid[])), 'kv:invalid',
  'a visitor sending screenshots is kv:invalid');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-3'),
    pg_temp.hash('ip-1'), reply_email => 'not an address')), 'kv:invalid',
  'a reply address of the wrong shape is kv:invalid');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id', reply_email => 'a@example.test')),
  'kv:invalid', 'a member sending a reply address is kv:invalid (the account''s own is used)');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id',
    shots => array[(:'a_media_ids'::uuid[])[1], (:'a_media_ids'::uuid[])[1]])), 'kv:invalid',
  'the same screenshot twice is kv:invalid');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id',
    shots => array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()])),
  'kv:invalid', 'more than feedback.max_screenshots is kv:invalid');
update kernel.config set value = 'false' where key = 'feedback.screenshots_enabled';
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id', shots => :'a_media_ids')), 'kv:invalid',
  'any screenshot while feedback.screenshots_enabled is off is kv:invalid');
update kernel.config set value = 'true' where key = 'feedback.screenshots_enabled';
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id', shots => array[gen_random_uuid()])),
  'kv:not_found', 'a screenshot that is gone is kv:not_found');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id', shots => array[:'b_media_id']::uuid[])),
  'kv:not_found', 'someone else''s media is kv:not_found');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), gen_random_uuid())), 'kv:not_found',
  'an unknown account is kv:not_found');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'minor_id')), 'kv:forbidden',
  'an under-age account is kv:forbidden, as it is everywhere but its gate');

update kernel.config set value = 'false' where key = 'feedback.enabled';
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id')), 'kv:feedback_off',
  'with feedback.enabled off, a new item is kv:feedback_off');
update feedback.submissions set attempted_at = now() - interval '61 seconds' where idempotency_key = :'v1_k';
select ok(pg_temp.admit(:'v1_k', null, pg_temp.hash('device-1'), pg_temp.hash('ip-1'))
          @> '{"first_try": false}', 'but an item already admitted is still returned');
update kernel.config set value = 'true' where key = 'feedback.enabled';
update kernel.config set value = 'false' where key = 'feedback.visitor_enabled';
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-3'),
    pg_temp.hash('ip-1'))), 'kv:feedback_off', 'with visitor_enabled off, a visitor is kv:feedback_off');
update kernel.config set value = 'true' where key = 'feedback.visitor_enabled';

-- The member's daily limit and the crash exception ----------------------------------------------

-- a has one item today (k1); four more reach the limit of 5.
select is(
  (select count(*)::integer from (select pg_temp.admit(gen_random_uuid(), :'a_id') r
                                  from generate_series(1, 4)) x where x.r ? 'reference'),
  4, 'a member sends five items in a day');
select is(pg_temp.as_role(:'a_id', 'select row_to_json(q)::text from api.feedback_quota() q')::jsonb,
  jsonb_build_object('daily_limit', 5, 'used', 5, 'crash_left', 2,
    'resets_at', pg_temp.day_start('America/Chicago', 1)),
  'the quota shows five of five used, two crash items left, and the next midnight in Chicago');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id')), 'kv:rate_limited',
  'the sixth item in a day is kv:rate_limited');
select ok(pg_temp.admit(:'k1_k', :'a_id') ? 'reference', 'a retry of an admitted item is not limited');
select is(
  (select count(*)::integer from (select pg_temp.admit(gen_random_uuid(), :'a_id', crash => true) r
                                  from generate_series(1, 2)) x where x.r ? 'reference'),
  2, 'the crash exception allows two more crash items');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'a_id', crash => true)), 'kv:rate_limited',
  'a third crash item past the limit is kv:rate_limited');
select is(pg_temp.as_role(:'a_id', 'select row_to_json(q)::text from api.feedback_quota() q')::jsonb
          @> '{"used": 7, "crash_left": 0}', true, 'the quota counts them');
select ok(pg_temp.admit(gen_random_uuid(), :'b_id') ? 'reference', 'another account is counted apart');

-- The day boundary is midnight in identity.day_time_zone.
update kernel.config set value = '"Asia/Tokyo"' where key = 'identity.day_time_zone';
insert into feedback.submissions (idempotency_key, account_id, kind, reference, created_at)
select gen_random_uuid(), :'c_id', 'problem', pg_temp.ref(g),
       pg_temp.day_start('Asia/Tokyo') - interval '1 second'
from generate_series(1, 5) g;
select ok(pg_temp.admit(gen_random_uuid(), :'c_id') ? 'reference',
  'five items a second before midnight in the configured zone count for the day before');
update feedback.submissions set created_at = pg_temp.day_start('Asia/Tokyo')
where account_id = :'c_id' and created_at <> now();
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'c_id')), 'kv:rate_limited',
  'at midnight they count for today');
select is(pg_temp.as_role(:'c_id', 'select row_to_json(q)::text from api.feedback_quota() q')::jsonb
            ->> 'resets_at',
  to_jsonb(pg_temp.day_start('Asia/Tokyo', 1)) #>> '{}',
  'the quota resets at the next midnight in that zone');
update kernel.config set value = '"America/Chicago"' where key = 'identity.day_time_zone';

-- Visitors: per device, per IP, and per hour ----------------------------------------------------

select ok(pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-1'), pg_temp.hash('ip-1')) ? 'reference',
  'a device''s second item today is admitted');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-1'),
    pg_temp.hash('ip-2'))), 'kv:rate_limited', 'its third, from any IP, is kv:rate_limited');
-- ip-1 has 2 items (device-1); four more devices with two each reach 10.
select is(
  (select count(*)::integer from (
     select pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-ip-' || d), pg_temp.hash('ip-1')) r
     from generate_series(1, 4) d, generate_series(1, 2) n) x where x.r ? 'reference'),
  8, 'other devices on the same IP send up to the IP''s limit');
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-new'),
    pg_temp.hash('ip-1'))), 'kv:rate_limited', 'past ten a day from one IP is kv:rate_limited');

update kernel.config set value = to_jsonb((select count(*) from feedback.submissions
  where account_id is null and created_at > now() - interval '1 hour'))
where key = 'feedback.visitor_hourly_cap';
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-9'),
    pg_temp.hash('ip-9'))), 'kv:rate_limited', 'past the visitors'' hourly cap, a visitor is kv:rate_limited');
select ok(pg_temp.admit(gen_random_uuid(), :'b_id') ? 'reference', 'while a member is not');
update kernel.config set value = to_jsonb((select count(*) from feedback.submissions
  where created_at > now() - interval '1 hour'))
where key = 'feedback.global_hourly_cap';
select is(pg_temp.err(pg_temp.admit(gen_random_uuid(), :'b_id')), 'kv:rate_limited',
  'past the global hourly cap, anyone is kv:rate_limited');
update kernel.config set value = '60' where key = 'feedback.global_hourly_cap';
update kernel.config set value = '20' where key = 'feedback.visitor_hourly_cap';

-- Quota for the caller only -------------------------------------------------------------------

select is(pg_temp.as_role(:'b_id', 'select row_to_json(q)::text from api.feedback_quota() q')::jsonb
          @> '{"daily_limit": 5, "used": 2, "crash_left": 2}', true,
  'a member''s quota counts only their own items');
select matches(pg_temp.as_role('anon', 'select row_to_json(q)::text from api.feedback_quota() q'),
  '^42501', 'a visitor cannot read a quota');
select is(pg_temp.no_account('select * from api.feedback_quota()'), 'kv:unauthenticated',
  'a token without an account is kv:unauthenticated');
select matches(pg_temp.as_role(:'minor_id', 'select row_to_json(q)::text from api.feedback_quota() q'),
  'kv:forbidden', 'an under-age account reading its quota is kv:forbidden');

-- The limit counts read through the indexes ---------------------------------------------------

create temp table bulk_accounts as
select tests.make_account() as account_id from generate_series(1, 40);
insert into feedback.submissions (idempotency_key, account_id, device_hash, ip_hash, kind, reference,
  created_at)
select gen_random_uuid(),
       case when g % 2 = 0 then (select array_agg(account_id) from bulk_accounts)[1 + g % 40] end,
       case when g % 2 = 1 then pg_temp.hash('bulk-' || g) end,
       case when g % 2 = 1 then pg_temp.hash('bulk-ip-' || (g % 500)) end,
       'idea', pg_temp.ref(1000 + g), now() - make_interval(hours => 2 + g % 2000)
from generate_series(1, 20000) g
-- An item admitted above has a random reference, which can be one of these.
on conflict (reference) do nothing;
analyze feedback.submissions;
select pg_stat_get_xact_numscans('feedback.submissions'::regclass) as n \gset seq_before_
select ok(pg_temp.admit(gen_random_uuid(), :'e_id') ? 'reference'
      and pg_temp.admit(gen_random_uuid(), null, pg_temp.hash('device-plan'), pg_temp.hash('ip-plan'))
          ? 'reference',
  'a member and a visitor are admitted at volume');
select is(pg_stat_get_xact_numscans('feedback.submissions'::regclass) - :seq_before_n, 0::bigint,
  'with no sequential scan of feedback.submissions');

select * from finish();
rollback;

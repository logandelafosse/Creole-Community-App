-- FB7 review: one issue per key under parallel sends (0082). While a send of a
-- pending item may still be creating its issue (60 seconds from its admission,
-- feedback.submissions.attempted_at), api.admit_feedback refuses another send
-- of the same key with kv:busy and counts no attempt. After the window it is
-- re-admitted (first_try false, attempted_at stamped again). A sent item is
-- returned as sent, window or not.
begin;
select plan(14);

-- Runs api.admit_feedback as service_role; the result, or {"error": message}.
create function pg_temp.admit(key uuid, account uuid, device text default null,
                              ip text default null)
returns jsonb
language plpgsql as $$
declare
  r jsonb;
begin
  perform tests.set_service();
  r := api.admit_feedback(key, account, device, ip, 'problem', null, false, false, null, '{}');
  perform tests.reset_role();
  return r;
exception when others then
  perform tests.reset_role();
  return jsonb_build_object('error', sqlerrm);
end $$;

create function pg_temp.hash(s text) returns text
language sql as $$ select encode(extensions.digest(s, 'sha256'), 'hex') $$;

create function pg_temp.row_of(key uuid) returns jsonb
language sql as $$
  select jsonb_build_object('attempts', attempts, 'attempted_now', attempted_at = now(),
                            'state', state)
  from feedback.submissions where idempotency_key = key
$$;

select has_column('feedback', 'submissions', 'attempted_at', 'feedback.submissions has attempted_at');

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select gen_random_uuid() as k \gset k_

select pg_temp.admit(:'k_k', :'a_id') as r \gset first_
select ok(:'first_r'::jsonb @> '{"state": "pending", "first_try": true}', 'a new item is admitted');
select is(pg_temp.row_of(:'k_k'), '{"attempts": 1, "attempted_now": true, "state": "pending"}'::jsonb,
  'its insert stamps attempted_at');

-- In flight --------------------------------------------------------------------------------

select is(pg_temp.admit(:'k_k', :'a_id') ->> 'error', 'kv:busy',
  'a second admit_feedback of the key within 60 seconds is kv:busy');
select is((pg_temp.row_of(:'k_k') ->> 'attempts')::integer, 1, 'and counts no attempt');
update feedback.submissions set attempted_at = now() - interval '59 seconds'
where idempotency_key = :'k_k';
select is(pg_temp.admit(:'k_k', :'a_id') ->> 'error', 'kv:busy', 'still kv:busy at 59 seconds');
select is(pg_temp.admit(:'k_k', :'b_id') ->> 'error', 'kv:forbidden',
  'another account''s send of the key is kv:forbidden, not kv:busy');

-- After the window -------------------------------------------------------------------------

update feedback.submissions set attempted_at = now() - interval '61 seconds'
where idempotency_key = :'k_k';
select pg_temp.admit(:'k_k', :'a_id') as r \gset again_
select ok(:'again_r'::jsonb @> jsonb_build_object('state', 'pending', 'first_try', false,
            'submission_id', :'first_r'::jsonb ->> 'submission_id'),
  'after 60 seconds the same item is admitted again, not on its first try');
select is(pg_temp.row_of(:'k_k'), '{"attempts": 2, "attempted_now": true, "state": "pending"}'::jsonb,
  'counting an attempt and stamping attempted_at again');
select is(pg_temp.admit(:'k_k', :'a_id') ->> 'error', 'kv:busy',
  'so a send right after that one is kv:busy again');

-- A visitor's item too -----------------------------------------------------------------------

select gen_random_uuid() as k \gset v_
select ok(pg_temp.admit(:'v_k', null, pg_temp.hash('fb7-device'), pg_temp.hash('fb7-ip'))
          @> '{"first_try": true}', 'a visitor''s item is admitted');
select is(pg_temp.admit(:'v_k', null, pg_temp.hash('fb7-device'), pg_temp.hash('fb7-ip')) ->> 'error',
  'kv:busy', 'and its second send within 60 seconds is kv:busy');

-- Sent items -----------------------------------------------------------------------------------

select tests.set_service() as _ \gset
select api.record_feedback_issue((:'first_r'::jsonb ->> 'submission_id')::uuid, 7) as _ \gset
select tests.reset_role() as _ \gset
select ok(pg_temp.admit(:'k_k', :'a_id') @> '{"state": "sent", "first_try": false}',
  'a sent item admitted within 60 seconds is returned as sent, not kv:busy');
select is(pg_temp.row_of(:'k_k'), '{"attempts": 2, "attempted_now": true, "state": "sent"}'::jsonb,
  'without counting an attempt');

select * from finish();
rollback;

-- 0145: visitors and accounts still at the sign-up steps share the visitors' hourly cap, so
-- the rest of the hour's room stays for members.
begin;
select plan(17);

-- One item as the send-feedback function admits it: 'ok', or the refusal.
create function pg_temp.send(account uuid, device text default null, ip text default null) returns text
language plpgsql as $$
begin
  perform tests.set_service();
  perform api.admit_feedback(gen_random_uuid(), account,
    encode(extensions.digest(device, 'sha256'), 'hex'), encode(extensions.digest(ip, 'sha256'), 'hex'),
    'problem', null, false, false, null, '{}');
  perform tests.reset_role();
  return 'ok';
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- How many of `times` items in a row go through.
create function pg_temp.sends(account uuid, times integer) returns integer
language plpgsql as $$
declare
  n integer := 0;
begin
  for i in 1..times loop
    if pg_temp.send(account) = 'ok' then n := n + 1; end if;
  end loop;
  return n;
end $$;

create function pg_temp.at_step(step text) returns uuid
language plpgsql as $$
declare
  id uuid := tests.make_account();
begin
  perform set_config('identity.advancing', 'on', true);
  update identity.accounts set access_state = step where account_id = id;
  perform set_config('identity.advancing', '', true);
  return id;
end $$;

select tests.make_member() as id \gset m_
create temp table joining as
select n, pg_temp.at_step((array['pending_age', 'pending_invite', 'pending_approval', 'pending_rules'])[1 + n % 4]) as id
from generate_series(1, 8) n;

select is(pg_temp.send(null, 'device 1', 'address 1'), 'ok', 'a visitor sends');
-- 19 more from accounts at each of the four steps, three each and one from the seventh.
select is(
  (select sum(pg_temp.sends(id, case when n = 7 then 1 else 3 end))::integer from joining where n <= 7),
  19, 'accounts at the sign-up steps send too, up to twenty an hour together with visitors');
select is(pg_temp.send((select id from joining where n = 8)), 'kv:rate_limited', 'the next one is refused');
select is(pg_temp.send(null, 'device 2', 'address 2'), 'kv:rate_limited', 'and so is the next visitor');
select is(
  pg_temp.sends(:'m_id', 5), 5,
  'a member still sends their five of the day');
select is(pg_temp.send(:'m_id'), 'kv:rate_limited', 'and no more, as before');

create temp table members as select tests.make_member() as id from generate_series(1, 8);
select is(
  (select sum(pg_temp.sends(id, 5))::integer from members), 35,
  'members have the other forty of the hour''s sixty');
select is((select count(*)::integer from feedback.submissions), 60, 'sixty in all');

-- A member's items don't use up the visitors' room.
delete from feedback.submissions;
select is(
  (select sum(pg_temp.sends(id, 5))::integer from members), 40,
  'forty from members');
select is(pg_temp.send((select id from joining where n = 1)), 'ok', 'leave an account at the steps room to send');

-- How an account is counted.
delete from feedback.submissions;
update kernel.config set value = '1' where key = 'feedback.visitor_hourly_cap';
select is(pg_temp.send((select id from joining where n = 2)), 'ok', 'one account at the steps fills a cap of one');
select is(pg_temp.send((select id from joining where n = 3)), 'kv:rate_limited', 'the next is refused');
select is(identity.advance((select id from joining where n = 2), 'request_deletion'), 'deletion_pending',
  'the first asks to be deleted');
select is(pg_temp.send((select id from joining where n = 3)), 'kv:rate_limited', 'and still counts');
select is(identity.advance(:'m_id', 'request_deletion'), 'deletion_pending', 'a member asks to be deleted');
select is(pg_temp.send(:'m_id'), 'ok', 'and is still counted as a member');

select ok(not has_function_privilege('authenticated', 'feedback.signing_up(identity.accounts)', 'execute')
  and not has_function_privilege('service_role', 'feedback.signing_up(identity.accounts)', 'execute')
  and not has_function_privilege('service_role',
    'feedback.admit_feedback(uuid,uuid,text,text,text,text,boolean,boolean,text,uuid[])', 'execute'),
  'neither function is granted to any role');

select * from finish();
rollback;

-- 0144: an account keeps the push tokens of its ten most recent devices, and a token that
-- goes to another account leaves an event without the token.
begin;
select plan(16);

create function pg_temp.register(account uuid, token text, platform text default 'android')
returns text language plpgsql as $$
begin
  perform tests.set_member(account);
  perform api.register_push_token(token, platform);
  perform tests.reset_role();
  return 'ok';
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;
-- The numbers of the account's tokens, in order.
create function pg_temp.devices(account uuid) returns text language sql as $$
  select string_agg(substring(token from '\[[a-z](\d+)\]'), ',' order by substring(token from '\[[a-z](\d+)\]')::int)
  from notifications.push_tokens where account_id = account
$$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_

select is((select value from kernel.config where key = 'notifications.max_devices'), '10', 'the limit is ten');

-- Ten devices, number 1 seen longest ago.
insert into notifications.push_tokens (token, account_id, platform, last_seen_at)
select 'ExponentPushToken[a' || n || ']', :'a_id', 'android', now() - (20 - n) * interval '1 day'
from generate_series(1, 9) n;
select is(pg_temp.register(:'a_id', 'ExponentPushToken[a10]'), 'ok', 'a tenth device registers');
select is(pg_temp.devices(:'a_id'), '1,2,3,4,5,6,7,8,9,10', 'and all ten are kept');
select is(pg_temp.register(:'a_id', 'ExponentPushToken[a1]'), 'ok', 'a known device registers again');
select is(pg_temp.devices(:'a_id'), '1,2,3,4,5,6,7,8,9,10', 'which adds none');
select is(pg_temp.register(:'a_id', 'ExponentPushToken[a11]', 'ios'), 'ok', 'an eleventh device registers');
select is(pg_temp.devices(:'a_id'), '1,3,4,5,6,7,8,9,10,11', 'and the one seen longest ago is dropped');
select is(pg_temp.register(:'a_id', 'ExponentPushToken[a2]'), 'ok', 'a dropped device that is used again registers');
select is(pg_temp.devices(:'a_id'), '1,2,4,5,6,7,8,9,10,11', 'and takes the place of the next oldest');

-- Another account's devices are its own.
select is(pg_temp.register(:'b_id', 'ExponentPushToken[b1]'), 'ok', 'another member registers a device');
select is(pg_temp.devices(:'a_id') || ' ' || pg_temp.devices(:'b_id'), '1,2,4,5,6,7,8,9,10,11 1',
  'which drops nothing of the first');
select is((select count(*)::integer from kernel.domain_events where event_type = 'push_token.moved'), 0,
  'no token has changed hands so far');

-- The same phone, signed in by someone else.
select is(pg_temp.register(:'b_id', 'ExponentPushToken[a11]', 'ios'), 'ok', 'a device signed in by another member moves to them');
select is(pg_temp.devices(:'a_id') || ' ' || pg_temp.devices(:'b_id'), '1,2,4,5,6,7,8,9,10 1,11', 'and leaves the first');
select is(
  (select jsonb_agg(payload) from kernel.domain_events where event_type = 'push_token.moved'),
  jsonb_build_array(jsonb_build_object('from_account_id', :'a_id', 'to_account_id', :'b_id', 'platform', 'ios')),
  'one event names the two accounts and the platform, not the token');

update kernel.config set value = '3' where key = 'notifications.max_devices';
select pg_temp.register(:'a_id', 'ExponentPushToken[a10]') as _ \gset
select is(array_length(string_to_array(pg_temp.devices(:'a_id'), ','), 1), 3,
  'a lower limit holds from the next registration');

select * from finish();
rollback;

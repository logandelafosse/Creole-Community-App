-- 0101: a language change queues no event, a deletion asked for and cancelled over and
-- over has a daily limit that never refuses a request, and a repeated block of the same
-- member writes one event a day.
begin;
select plan(20);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;
create function pg_temp.events(kind text) returns integer language sql as $$
  select count(*)::integer from kernel.domain_events where event_type like kind $$;
create function pg_temp.pending() returns integer language sql as $$
  select count(*)::integer from kernel.domain_events where delivered_at is null $$;
-- Ask for a deletion; 'ok' or the refusal.
create function pg_temp.ask(account uuid) returns text language sql as $$
  select replace(pg_temp.as_account(account, 'select (api.request_deletion() is not null)::text'),
    'true', 'ok') $$;
create function pg_temp.cancel(account uuid) returns text language sql as $$
  select pg_temp.as_account(account, 'select api.cancel_deletion()') $$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset c_
select actors.actor_of(:'a_id') as id \gset aa_
select actors.actor_of(:'b_id') as id \gset ba_
select actors.actor_of(:'c_id') as id \gset ca_

-- Language ---------------------------------------------------------------------------------

select pg_temp.pending() as n \gset before_
select pg_temp.as_account(:'a_id', format('select api.save_ui_language(%L)::text', l))
from unnest(array['fr', 'en', 'lou']) l \g /dev/null
select is(pg_temp.pending(), :before_n, 'changing the language queues no event');
select is(pg_temp.as_account(:'a_id', 'select ui_language from api.get_gate()'), 'lou',
  'the last language is saved');

-- Deletion requests ----------------------------------------------------------------------

select is(kernel.config('identity.deletion_requests_per_day'), '5'::jsonb, 'five requests a day');
select is(
  (select array_agg(pg_temp.ask(:'a_id') || ' ' || pg_temp.cancel(:'a_id'))
   from generate_series(1, 4)),
  array_fill('ok active'::text, array[4]), 'four requests, each cancelled');
select is(pg_temp.ask(:'a_id'), 'ok', 'the fifth request goes through');
select is(pg_temp.cancel(:'a_id'), 'kv:rate_limited', 'and stays: it can''t be cancelled yet');
select is(
  (select row(access_state, purge_at > now() + interval '13 days')::text
   from identity.accounts where account_id = :'a_id'),
  '(deletion_pending,t)', 'the account still waits its 14 days');
select is(pg_temp.events('account.deletion_%'), 9, 'nine events in all');
select is(pg_temp.ask(:'b_id') || ' ' || pg_temp.cancel(:'b_id'), 'ok active',
  'another member is not counted with them');

update kernel.domain_events set created_at = now() - interval '25 hours'
where id = (select min(id) from kernel.domain_events
            where event_type = 'account.deletion_requested' and payload->>'account_id' = :'a_id');
select is(pg_temp.cancel(:'a_id'), 'active', 'once the oldest is a day old, the cancel works');
select is(pg_temp.ask(:'a_id'), 'ok', 'a request is never refused by the limit');
select is(pg_temp.cancel(:'a_id'), 'kv:rate_limited', 'though its cancel is');
update identity.accounts set purge_at = now() + interval '23 hours' where account_id = :'a_id';
select is(pg_temp.cancel(:'a_id'), 'active', 'but not in the last day before the purge');
select is(pg_temp.cancel(:'a_id'), 'kv:invalid_transition',
  'with nothing pending, the answer is the usual one');

update kernel.config set value = '0' where key = 'identity.deletion_requests_per_day';
select is(pg_temp.ask(:'c_id') || ' ' || pg_temp.cancel(:'c_id'), 'ok kv:rate_limited',
  'the setting is read, and is at least one');
update kernel.config set value = '5' where key = 'identity.deletion_requests_per_day';
select is(pg_temp.cancel(:'c_id'), 'active', 'and works again at once');

-- Blocks ----------------------------------------------------------------------------------

select pg_temp.as_account(:'a_id', format('select api.block(%L)::text', :'ba_id')),
       pg_temp.as_account(:'a_id', format('select api.unblock(%L)::text', :'ba_id'))
from generate_series(1, 5) \g /dev/null
select pg_temp.as_account(:'a_id', format('select api.block(%L)::text', :'ba_id')) \g /dev/null
select is(pg_temp.events('block.created'), 1, 'six blocks of one member write one event');
select ok(graph.blocked_between(:'aa_id', :'ba_id'), 'and the last block is in place');
select pg_temp.as_account(:'a_id', format('select api.block(%L)::text', :'ca_id')),
       pg_temp.as_account(:'b_id', format('select api.block(%L)::text', :'aa_id')) \g /dev/null
select is(pg_temp.events('block.created'), 3, 'another member, or the other way round, is another event');
update kernel.domain_events set created_at = now() - interval '25 hours' where event_type = 'block.created';
select pg_temp.as_account(:'a_id', format('select api.unblock(%L)::text', :'ba_id')) \g /dev/null
select pg_temp.as_account(:'a_id', format('select api.block(%L)::text', :'ba_id')) \g /dev/null
select is(pg_temp.events('block.created'), 4, 'and so is the same block a day later');

select * from finish();
rollback;

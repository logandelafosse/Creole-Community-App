-- 0146: a sign-up that is cleaned up goes through the purge, which tells Apple, when it
-- holds an Apple token; the others are deleted by the clean-up as before.
begin;
select plan(17);

create function pg_temp.try(sql text) returns text
language plpgsql as $$
begin
  execute sql;
  return 'ok';
exception when others then
  return sqlerrm;
end $$;
create function pg_temp.state(account uuid) returns text language sql as $$
  select coalesce((select access_state from identity.accounts where account_id = account), 'gone')
$$;
create function pg_temp.due(account uuid) returns boolean language sql as $$
  select exists (select from api.due_purges() d where d.account_id = account)
$$;
-- An account at a step of the sign-up, with an Apple token or without.
create function pg_temp.at_step(step text, waited interval, apple boolean) returns uuid
language plpgsql as $$
declare
  id uuid := tests.make_account();
begin
  perform set_config('identity.advancing', 'on', true);
  update identity.accounts set access_state = step, state_changed_at = now() - waited where account_id = id;
  perform set_config('identity.advancing', '', true);
  if apple then perform api.store_apple_token(id, 'token of ' || id); end if;
  return id;
end $$;

select pg_temp.at_step('pending_invite', '8 days', true) as id \gset apple_
select pg_temp.at_step('pending_invite', '8 days', false) as id \gset email_
select pg_temp.at_step('pending_invite', '6 days', true) as id \gset young_
select pg_temp.at_step('pending_approval', '1 hour', true) as id \gset turned_
update identity.accounts set purge_at = now() where account_id = :'turned_id';
select pg_temp.at_step('pending_approval', '90 days', true) as id \gset waiting_

select is(identity.cleanup_pending(), 1, 'the clean-up deletes one account itself');
select is(pg_temp.state(:'email_id'), 'gone', 'the one with no Apple token');
select is(pg_temp.state(:'apple_id'), 'deletion_pending', 'one with a token is handed to the purge instead');
select is(pg_temp.state(:'turned_id'), 'deletion_pending', 'so is one that was turned down');
select ok(pg_temp.due(:'apple_id') and pg_temp.due(:'turned_id'), 'both are due at the next purge');
select is(pg_temp.state(:'young_id') || ' ' || pg_temp.state(:'waiting_id'), 'pending_invite pending_approval',
  'an account still inside its time, or waiting for an answer, stays as it is');
select is(
  (select stats from kernel.job_runs where job = 'identity_cleanup_pending' order by id desc limit 1),
  '{"purged": 1, "handed_over": 2}'::jsonb, 'the run records both counts');
select is(
  (select count(*)::integer from kernel.domain_events
   where event_type = 'account.purged' and payload ->> 'account_id' in (:'apple_id', :'turned_id')),
  0, 'the purge of the two is not announced yet');

-- What the delete-account function does next: read the token, revoke it, then purge.
select is((select refresh_token from api.apple_refresh_token(:'apple_id')), 'token of ' || :'apple_id',
  'the purge can still read the token to revoke it');
select is((select give_up from api.apple_refresh_token(:'apple_id')), false,
  'and tries again on later days if Apple does not answer');
select is(pg_temp.try(format('select identity.cancel_deletion(%L)', :'apple_id')), 'kv:invalid_transition',
  'the deletion can no longer be cancelled');
select is(identity.cleanup_pending(), 0, 'the next clean-up leaves the account to the purge');
select is(pg_temp.try(format('select api.purge_account(%L)', :'apple_id')), 'ok', 'the purge erases it');
select is(pg_temp.state(:'apple_id'), 'gone', 'the account');
select is((select count(*)::integer from auth.users where id = :'apple_id'), 0, 'the sign-in');
select is((select count(*)::integer from identity.apple_tokens where account_id = :'apple_id'), 0,
  'and the token');

select ok(not has_function_privilege('authenticated', 'identity.cleanup_pending()', 'execute')
  and not has_function_privilege('anon', 'identity.cleanup_pending()', 'execute'),
  'members and visitors cannot run the clean-up');

select * from finish();
rollback;

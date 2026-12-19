-- K98: the daily purge (US-61, tech spec 3.12). api.due_purges lists the
-- accounts the delete-account function purges: deletions past purge_at and
-- age_ineligible accounts past their retention, oldest first, at most
-- identity.purge_batch. Both go through api.purge_account; afterwards the
-- person can sign up again with the same email as a new account. A deletion
-- can no longer be cancelled once its purge time has passed (the function
-- deletes Storage files before the SQL purge). Only service_role runs any of it.
begin;
select plan(19);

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

create function pg_temp.due() returns uuid[]
language plpgsql as $$
declare
  ids uuid[];
begin
  perform tests.set_service();
  select coalesce(array_agg(d.account_id), '{}') into ids from api.due_purges() d;
  perform tests.reset_role();
  return ids;
end $$;

-- People --------------------------------------------------------------------------------------

-- d and e: deletions past purge_at (e earlier); g: a deletion in its grace
-- period; a: active; m: age_ineligible past retention; y: age_ineligible kept.
select tests.make_member('gone@example.test') as id \gset d_
select tests.make_member() as id \gset e_
select tests.make_member() as id \gset g_
select tests.make_member() as id \gset a_
select tests.make_account() as id \gset m_
select tests.make_account() as id \gset y_
select identity.request_deletion(:'d_id'), identity.request_deletion(:'e_id'),
       identity.request_deletion(:'g_id');
select identity.advance(:'m_id', 'age_minor'), identity.advance(:'y_id', 'age_minor');
update identity.accounts set purge_at = now() - interval '1 hour' where account_id = :'d_id';
update identity.accounts set purge_at = now() - interval '2 days' where account_id = :'e_id';
update identity.accounts set purge_at = now() - interval '1 day' where account_id = :'m_id';

-- The due list --------------------------------------------------------------------------------

select is(pg_temp.due(), array[:'e_id', :'m_id', :'d_id']::uuid[],
  'due: deletions past purge_at and age_ineligible accounts past retention, oldest first');

update kernel.config set value = '2' where key = 'identity.purge_batch';
select is(pg_temp.due(), array[:'e_id', :'m_id']::uuid[],
  'the list holds at most identity.purge_batch accounts');
update kernel.config set value = '100' where key = 'identity.purge_batch';

-- A turned-down applicant stays with the SQL cleanup (0007): it is not listed.
insert into kernel.config (key, value) values ('identity.signup_mode', '"approval"')
on conflict (key) do update set value = excluded.value;
select tests.make_account() as id \gset r_
select identity.advance(:'r_id', 'age_adult');
update identity.accounts set purge_at = now() - interval '1 day' where account_id = :'r_id';
select ok(not (:'r_id' = any (pg_temp.due())), 'a turned-down applicant is not listed');

-- Privileges ----------------------------------------------------------------------------------

select ok(
  has_function_privilege('service_role', 'api.due_purges()', 'execute')
  and not has_function_privilege('anon', 'api.due_purges()', 'execute')
  and not has_function_privilege('authenticated', 'api.due_purges()', 'execute')
  and not has_function_privilege('anon', 'identity.purge_tick()', 'execute')
  and not has_function_privilege('authenticated', 'identity.purge_tick()', 'execute'),
  'only service_role reads the due list; nobody but the server runs the tick');
select is(pg_temp.as_account(:'a_id', 'select count(*) from api.due_purges()'),
  'permission denied for function due_purges', 'a member cannot read the due list');

-- The tick does nothing without pg_net and the Vault secrets.
select is(identity.purge_tick(), null, 'the tick does nothing until pg_net and Vault are set up');

-- No cancel once the purge is due ---------------------------------------------------------------

select is(pg_temp.as_account(:'d_id', 'select api.cancel_deletion()'), 'kv:invalid_transition',
  'a deletion past its purge time can no longer be cancelled');
select is(pg_temp.as_account(:'g_id', 'select api.cancel_deletion()'), 'active',
  'a deletion in its grace period can still be cancelled');

-- The last admin ----------------------------------------------------------------------------

-- l: the only admin; k: an admin who asks while l remains, then l steps down.
select tests.make_member() as id \gset l_
select tests.make_member() as id \gset k_
insert into identity.roles (account_id, role) values (:'l_id', 'admin');
select is(pg_temp.as_account(:'l_id', 'select api.request_deletion()'), 'kv:last_admin',
  'the last admin cannot ask for a deletion');
insert into identity.roles (account_id, role) values (:'k_id', 'admin');
select identity.request_deletion(:'k_id');
delete from identity.roles where account_id = :'l_id';
update identity.accounts set purge_at = now() - interval '1 day' where account_id = :'k_id';
select ok(not (:'k_id' = any (pg_temp.due())),
  'a deletion past purge_at that is now the last admin is not listed, so no file is deleted');
select is(pg_temp.as_account(:'k_id', 'select api.cancel_deletion()'), 'active',
  'and that admin can still cancel');

-- Age-ineligible accounts ----------------------------------------------------------------------

select tests.set_service();
select throws_ok(format('select api.purge_account(%L)', :'y_id'), 'kv:not_due',
  'an age_ineligible account inside its retention is not purged');
select lives_ok(format('select api.purge_account(%L)', :'m_id'),
  'an age_ineligible account past its retention is purged');
select tests.reset_role();
select is((select count(*)::int from auth.users where id = :'m_id'), 0,
  'its sign-in user is gone');

select identity.cleanup_pending();
select is((select count(*)::int from identity.accounts where account_id = :'y_id'), 1,
  'the SQL cleanup leaves age_ineligible accounts to the delete-account function');

-- Signing up again ----------------------------------------------------------------------------

select tests.set_service();
select lives_ok(format('select api.purge_account(%L)', :'d_id'), 'a due deletion is purged');
select tests.reset_role();
select is((select count(*)::int from auth.users where email = 'gone@example.test'), 0,
  'the purge removes the sign-in user, so the email is free');
select tests.make_account('gone@example.test') as id \gset n_
select is(
  (select row(a.access_state, a.account_id <> :'d_id')::text
   from identity.accounts a where a.account_id = :'n_id'),
  '(pending_age,t)', 'the same email signs up again as a new account at the start of the gate');
select ok(not (:'d_id' = any (pg_temp.due())), 'a purged account leaves the due list');

select * from finish();
rollback;

-- 0060 the daily purge (K98, US-61; tech spec 3.12).
--
-- Each day at 09:00 UTC pg_cron runs identity.purge_tick(), which posts to
-- the delete-account Edge Function with the cron secret (same Vault secrets
-- as the dispatcher; it does nothing until they exist). The function reads
-- api.due_purges() and, for each account, revokes Sign in with Apple, deletes
-- the account's Storage folder, and then calls api.purge_account (0059).
-- The SQL purge goes last: until it succeeds the account is still listed,
-- so a failed step is retried by the next run.

insert into kernel.config (key, value) values
  -- Accounts one run takes; the rest wait for the next run.
  ('identity.purge_batch', '100')
on conflict (key) do nothing;

-- The account holds the only admin role. Callers take 0055's lock first.
create function identity.is_last_admin(account uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select identity.has_role(is_last_admin.account, 'admin') and not exists (
    select from identity.roles r where r.role = 'admin' and r.account_id <> is_last_admin.account)
$$;

revoke execute on function identity.is_last_admin(uuid) from public, anon, authenticated;

-- Due: deletion_pending past purge_at, or age_ineligible past its retention
-- (purge_at, 0004). Same locks and checks as 0059 otherwise.
create or replace function identity.require_purge_due(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  a identity.accounts;
begin
  perform from identity.roles r where r.role = 'admin' order by r.account_id for update;
  select x.* into a from identity.accounts x where x.account_id = require_purge_due.account
  for update;
  if a.account_id is null then
    return;
  end if;
  if a.access_state not in ('deletion_pending', 'age_ineligible')
     or a.purge_at is null or a.purge_at > now() then
    raise exception 'kv:not_due';
  end if;
  if identity.is_last_admin(a.account_id) then
    raise exception 'kv:last_admin';
  end if;
end
$$;

-- As in 0058, refused for the last admin (kv:last_admin), whose purge would fail.
create or replace function identity.request_deletion(account uuid)
returns timestamptz
language plpgsql
set search_path = ''
as $$
declare
  changed_at timestamptz;
  turned_down boolean;
  purge timestamptz;
begin
  perform from identity.roles r where r.role = 'admin' order by r.account_id for update;
  if identity.is_last_admin(request_deletion.account) then
    raise exception 'kv:last_admin';
  end if;
  select a.state_changed_at, a.access_state = 'pending_approval' and a.purge_at is not null
  into changed_at, turned_down
  from identity.accounts a where a.account_id = request_deletion.account for update;
  if turned_down then
    raise exception 'kv:invalid_transition';
  end if;
  perform identity.advance(request_deletion.account, 'request_deletion');
  update identity.accounts a set resume_changed_at = changed_at
  where a.account_id = request_deletion.account
  returning a.purge_at into purge;
  perform identity.end_sessions(request_deletion.account);
  return purge;
end
$$;

-- As in 0058, refused once purge_at has passed, unless the account became the
-- last admin since (never listed as due, so its files are untouched).
create or replace function identity.cancel_deletion(account uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  back_to text;
begin
  perform from identity.roles r where r.role = 'admin' order by r.account_id for update;
  perform from identity.accounts a
  where a.account_id = cancel_deletion.account and a.access_state = 'deletion_pending'
    and a.purge_at <= now() and not identity.is_last_admin(a.account_id)
  for update;
  if found then
    raise exception 'kv:invalid_transition';
  end if;
  back_to := identity.advance(cancel_deletion.account, 'cancel_deletion');
  update identity.accounts a
  set state_changed_at = case when back_to = 'suspended'
                              then coalesce(a.resume_changed_at, a.state_changed_at)
                              else a.state_changed_at end,
      resume_changed_at = null
  where a.account_id = cancel_deletion.account;
  return back_to;
end
$$;

-- As in 0007, without age_ineligible accounts (the delete-account function
-- purges them, so their Apple sign-in is revoked too).
create or replace function identity.cleanup_pending()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  run_id bigint := kernel.start_job('identity_cleanup_pending');
  gone uuid[];
begin
  select coalesce(array_agg(a.account_id), '{}') into gone
  from identity.accounts a
  where (a.access_state = 'pending_invite'
         and a.state_changed_at < now() - make_interval(
           days => kernel.config_int('identity.pending_invite_days', 7)))
     or (a.access_state = 'pending_approval'
         and a.purge_at is not null and a.purge_at <= now());

  delete from auth.users u where u.id = any (gone);

  perform kernel.emit('account.purged', jsonb_build_object('account_id', g))
  from unnest(gone) as g;

  perform kernel.finish_job(run_id, 'ok', jsonb_build_object('purged', coalesce(array_length(gone, 1), 0)));
  return coalesce(array_length(gone, 1), 0);
end
$$;

-- Calls delete-account with the cron secret, like media.cleanup_tick. Waits
-- up to 120 seconds, as long as a run may take.
create function identity.purge_tick()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  base_url text;
  secret text;
begin
  if to_regclass('vault.decrypted_secrets') is null or not exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'net' and p.proname = 'http_post'
  ) then
    return null;
  end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into base_url using 'kv_functions_url';
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into secret using 'kv_cron_secret';
  if base_url is null or secret is null then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base_url, '/') || '/delete-account',
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
    timeout_milliseconds := 120000
  );
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-delete-account', '0 9 * * *', 'select identity.purge_tick()');
  end if;
end
$$;

revoke execute on function identity.purge_tick() from public, anon, authenticated;
grant execute on function identity.purge_tick() to service_role;

-- api: for the delete-account Edge Function, service role only -------------------------

-- Accounts whose purge is due (never the last admin, whom the purge refuses),
-- longest due first, at most identity.purge_batch.
create function api.due_purges()
returns table (account_id uuid)
language sql
security definer
set search_path = ''
as $$
  select a.account_id
  from identity.accounts a
  where a.access_state in ('deletion_pending', 'age_ineligible')
    and a.purge_at is not null and a.purge_at <= now()
    and not identity.is_last_admin(a.account_id)
  order by a.purge_at, a.account_id
  limit kernel.config_int('identity.purge_batch', 100)
$$;

revoke execute on function api.due_purges() from public, anon, authenticated;
grant execute on function api.due_purges() to service_role;

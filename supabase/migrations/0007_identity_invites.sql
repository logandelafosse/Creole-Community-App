-- K30: invite codes, the sign-up mode, approval, and the daily cleanup of
-- accounts that never got in.
--
-- Codes are stored hashed (sha256 of the code with spaces and dashes removed
-- and letters upper-cased), so a database read does not reveal working codes.

insert into kernel.config (key, value) values
  -- Days an account may wait at the invite step before it is purged.
  ('identity.pending_invite_days', '7'),
  -- Invite code tries per account per hour (against guessing codes).
  ('identity.invite_attempts_per_hour', '10');

create table identity.invite_codes (
  id bigint generated always as identity primary key,
  code_hash text not null unique,
  max_uses integer not null check (max_uses between 1 and 10000),
  uses integer not null default 0 check (uses >= 0 and uses <= max_uses),
  expires_at timestamptz,
  created_by uuid references identity.accounts (account_id) on delete set null,
  created_at timestamptz not null default now()
);

create table identity.invite_redemptions (
  code_id bigint not null references identity.invite_codes (id) on delete cascade,
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  redeemed_at timestamptz not null default now(),
  primary key (code_id, account_id)
);
create index invite_redemptions_account on identity.invite_redemptions (account_id);

create table identity.invite_attempts (
  id bigint generated always as identity primary key,
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  attempted_at timestamptz not null default now()
);
create index invite_attempts_account_time on identity.invite_attempts (account_id, attempted_at);

-- Only the definer functions below touch these tables.
alter table identity.invite_codes enable row level security;
alter table identity.invite_redemptions enable row level security;
alter table identity.invite_attempts enable row level security;
revoke all on identity.invite_codes, identity.invite_redemptions, identity.invite_attempts
  from public, anon, authenticated;
grant select, insert, update, delete
  on identity.invite_codes, identity.invite_redemptions, identity.invite_attempts
  to service_role;

-- The stored form of a code.
create function identity.invite_hash(code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(
    pg_catalog.sha256(convert_to(upper(regexp_replace(coalesce(invite_hash.code, ''), '[\s-]', '', 'g')), 'UTF8')),
    'hex'
  )
$$;

-- Raises kv:forbidden unless the caller is an admin.
create function identity.require_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  if not identity.has_role(caller, 'admin') then
    raise exception 'kv:forbidden';
  end if;
  return caller;
end
$$;

-- Redeeming -------------------------------------------------------------------

-- Moves the caller from the invite step to the rules step.
--
-- A refused code is returned as `error` rather than raised, because a raise
-- would roll back the recorded attempt and the hourly limit would never bite.
-- error: invite_invalid | invite_used_up | invite_expired | rate_limited.
create function api.redeem_invite(code text)
returns table (state text, error text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_state text;
  tries integer;
  found_code identity.invite_codes;
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  select a.access_state into caller_state from identity.accounts a where a.account_id = caller;
  if not found then
    raise exception 'kv:not_found';
  end if;
  if caller_state <> 'pending_invite' then
    raise exception 'kv:invalid_transition';
  end if;

  select count(*) into tries
  from identity.invite_attempts t
  where t.account_id = caller and t.attempted_at > now() - interval '1 hour';
  if tries >= kernel.config_int('identity.invite_attempts_per_hour', 10) then
    return query select null::text, 'rate_limited'::text;
    return;
  end if;
  insert into identity.invite_attempts (account_id) values (caller);

  select c.* into found_code
  from identity.invite_codes c
  where c.code_hash = identity.invite_hash(redeem_invite.code)
  for update;
  if not found then
    return query select null::text, 'invite_invalid'::text;
    return;
  end if;
  if found_code.expires_at is not null and found_code.expires_at <= now() then
    return query select null::text, 'invite_expired'::text;
    return;
  end if;
  if found_code.uses >= found_code.max_uses then
    return query select null::text, 'invite_used_up'::text;
    return;
  end if;

  update identity.invite_codes c set uses = c.uses + 1 where c.id = found_code.id;
  insert into identity.invite_redemptions (code_id, account_id) values (found_code.id, caller);
  return query select identity.advance(caller, 'invite_redeemed'), null::text;
end
$$;

-- Admin -------------------------------------------------------------------------

create function api.set_signup_mode(mode text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := identity.require_admin();
begin
  if set_signup_mode.mode is null or set_signup_mode.mode not in ('invite_only', 'approval', 'open') then
    raise exception 'kv:invalid';
  end if;
  update kernel.config c
  set value = to_jsonb(set_signup_mode.mode), updated_by = caller, updated_at = now()
  where c.key = 'identity.signup_mode';
  perform kernel.emit('signup_mode.changed',
    jsonb_build_object('mode', set_signup_mode.mode, 'changed_by', caller));
end
$$;

-- Makes `count` new codes and returns them once; only their hashes are kept.
-- Codes are ten characters from an alphabet without 0, O, 1 or I, shown as
-- two groups of five.
create function api.create_invite_codes(
  count integer,
  max_uses integer default 1,
  expires_at timestamptz default null
)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := identity.require_admin();
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  picks constant integer[] := array[0, 1, 2, 3, 4, 5, 10, 11, 12, 13];
  made text[] := '{}';
  bytes bytea;
  plain text;
  i integer;
begin
  if create_invite_codes.count is null or create_invite_codes.count not between 1 and 500
     or create_invite_codes.max_uses is null or create_invite_codes.max_uses not between 1 and 10000
     or (create_invite_codes.expires_at is not null and create_invite_codes.expires_at <= now()) then
    raise exception 'kv:invalid';
  end if;
  while coalesce(array_length(made, 1), 0) < create_invite_codes.count loop
    -- gen_random_uuid() uses the strong random source; bytes 6 and 8 hold
    -- the version and variant bits, so they are skipped.
    bytes := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    plain := '';
    foreach i in array picks loop
      plain := plain || substr(alphabet, 1 + get_byte(bytes, i) % 32, 1);
    end loop;
    insert into identity.invite_codes (code_hash, max_uses, expires_at, created_by)
    values (identity.invite_hash(plain), create_invite_codes.max_uses, create_invite_codes.expires_at, caller)
    on conflict (code_hash) do nothing;
    if found then
      made := made || (substr(plain, 1, 5) || '-' || substr(plain, 6, 5));
    end if;
  end loop;
  perform kernel.emit('invite_codes.created', jsonb_build_object(
    'count', create_invite_codes.count, 'max_uses', create_invite_codes.max_uses,
    'expires_at', create_invite_codes.expires_at, 'created_by', caller));
  return made;
end
$$;

-- Approves an account waiting for approval (approval mode), or turns it down.
-- A turned-down account is purged by the next daily cleanup.
create function api.approve_account(account uuid, approve boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := identity.require_admin();
  account_state text;
begin
  if approve_account.account is null or approve_account.approve is null then
    raise exception 'kv:invalid';
  end if;
  if approve_account.approve then
    return identity.advance(approve_account.account, 'approved');
  end if;
  select a.access_state into account_state
  from identity.accounts a where a.account_id = approve_account.account;
  if not found then
    raise exception 'kv:not_found';
  end if;
  if account_state <> 'pending_approval' then
    raise exception 'kv:invalid_transition';
  end if;
  update identity.accounts a set purge_at = now() where a.account_id = approve_account.account;
  return account_state;
end
$$;

-- Daily cleanup -----------------------------------------------------------------

-- Purges accounts that never got in: left at the invite step too long,
-- turned down while waiting for approval, or age_ineligible past their
-- retention. None of them could post anything, so deleting the sign-in user
-- (which cascades to their identity rows) is the whole purge.
create function identity.cleanup_pending()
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
     or (a.access_state in ('pending_approval', 'age_ineligible')
         and a.purge_at is not null and a.purge_at <= now());

  delete from auth.users u where u.id = any (gone);

  perform kernel.emit('account.purged', jsonb_build_object('account_id', g))
  from unnest(gone) as g;

  perform kernel.finish_job(run_id, 'ok', jsonb_build_object('purged', coalesce(array_length(gone, 1), 0)));
  return coalesce(array_length(gone, 1), 0);
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    -- 09:15 UTC is early morning in Louisiana.
    perform cron.schedule('kv-identity-cleanup-pending', '15 9 * * *', 'select identity.cleanup_pending()');
  end if;
end
$$;

-- Privileges --------------------------------------------------------------------

revoke execute on function
  identity.invite_hash(text),
  identity.require_admin(),
  identity.cleanup_pending()
from public, anon, authenticated;
grant execute on function identity.cleanup_pending() to service_role;

revoke execute on function
  api.redeem_invite(text),
  api.set_signup_mode(text),
  api.create_invite_codes(integer, integer, timestamptz),
  api.approve_account(uuid, boolean)
from public, anon;
grant execute on function
  api.redeem_invite(text),
  api.set_signup_mode(text),
  api.create_invite_codes(integer, integer, timestamptz),
  api.approve_account(uuid, boolean)
to authenticated, service_role;

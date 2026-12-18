-- K90: the reads behind the admin screen. The writes (set_signup_mode,
-- create_invite_codes, approve_account) came with K30 in 0007.
--
-- get_my_roles lets the app hide admin routes from everyone else; the other
-- reads raise kv:forbidden for anyone but an admin (identity.require_admin),
-- so a non-admin gets nothing even by calling them directly.

-- The caller's own community roles. Runs as the caller: the roles_own policy
-- shows each account only its own rows. Accounts still at the gate (or
-- closed) are refused, like every api call but get_gate.
create function api.get_my_roles()
returns text[]
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if not exists (
    select from identity.accounts a
    where a.account_id = caller and a.access_state in ('active', 'suspended', 'deletion_pending')
  ) then
    raise exception 'kv:not_active';
  end if;
  return (
    select coalesce(array_agg(r.role order by r.role), '{}')
    from identity.roles r
    where r.account_id = caller
  );
end
$$;

-- The current sign-up mode: invite_only, approval or open.
create function api.get_signup_mode()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform identity.require_admin();
  return identity.config_text('identity.signup_mode', 'invite_only');
end
$$;

-- Invite codes, newest first, with their use counts; 50 a page, each page
-- after the code id it is given. Codes are stored hashed, so the list shows
-- their numbers and limits, never the codes.
create function api.list_invite_codes(before_id bigint default null)
returns table (
  code_id bigint, max_uses integer, uses integer, expires_at timestamptz, created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform identity.require_admin();
  return query
  select c.id, c.max_uses, c.uses, c.expires_at, c.created_at
  from identity.invite_codes c
  where list_invite_codes.before_id is null or c.id < list_invite_codes.before_id
  order by c.id desc
  limit 50;
end
$$;

-- Accounts waiting for approval, the longest wait first (up to 100). An
-- account already turned down (purge_at set) is not listed. Such an account
-- has no profile yet, so the admin sees the address it signed in with and
-- the name its sign-in provider gave, if any.
create function api.list_pending_accounts()
returns table (account_id uuid, email text, name text, waiting_since timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform identity.require_admin();
  return query
  select a.account_id, u.email::text,
         nullif(btrim(coalesce(u.raw_user_meta_data ->> 'full_name',
                               u.raw_user_meta_data ->> 'name')), ''),
         a.state_changed_at
  from identity.accounts a
  join auth.users u on u.id = a.account_id
  where a.access_state = 'pending_approval' and a.purge_at is null
  order by a.state_changed_at, a.account_id
  limit 100;
end
$$;

revoke execute on function
  api.get_my_roles(),
  api.get_signup_mode(),
  api.list_invite_codes(bigint),
  api.list_pending_accounts()
from public, anon;
grant execute on function
  api.get_my_roles(),
  api.get_signup_mode(),
  api.list_invite_codes(bigint),
  api.list_pending_accounts()
to authenticated;

-- 0099 control over invite codes.
--
-- An admin can cancel a code (api.cancel_invite_code) and see who used it
-- (api.list_invite_uses). The admin screen fills in an expiry for new codes
-- from kernel.config (api.get_invite_default_days). api.create_invite_codes is
-- unchanged: a code made with no expiry never expires.
--
-- A cancelled code keeps its row and its uses. People who joined with it stay.

insert into kernel.config (key, value) values
  -- Days until a new code expires, as the admin screen fills it in. The admin
  -- can change or clear it for each batch. 0 leaves the field empty.
  ('identity.invite_default_days', '14');

alter table identity.invite_codes add column cancelled_at timestamptz;

-- Redeeming -------------------------------------------------------------------

-- As in 0007, and a cancelled code answers invite_expired. The check reads the
-- locked row's cancelled_at rather than comparing times: a redeem that began
-- before the cancel and waited for the row has an earlier now().
create or replace function api.redeem_invite(code text)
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
  if found_code.cancelled_at is not null
     or (found_code.expires_at is not null and found_code.expires_at <= now()) then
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

-- Cancels a code, so nobody else can join with it. Returns false when there is
-- nothing left to cancel: the code is already cancelled, expired or used up.
-- kv:not_found for a number no code has. The 'moderate' action kind has no
-- rate limit in kernel.config.
create function api.cancel_invite_code(code_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid;
begin
  perform moderation.require(moderation.admit('moderate'));
  caller := identity.require_admin();
  -- Waits for a redeem that holds the row, then checks the row it left.
  update identity.invite_codes c set cancelled_at = now()
  where c.id = cancel_invite_code.code_id
    and c.cancelled_at is null
    and c.uses < c.max_uses
    and (c.expires_at is null or c.expires_at > now());
  if not found then
    if not exists (select from identity.invite_codes c where c.id = cancel_invite_code.code_id) then
      raise exception 'kv:not_found';
    end if;
    return false;
  end if;
  perform kernel.emit('invite_codes.cancelled',
    jsonb_build_object('code_id', cancel_invite_code.code_id, 'cancelled_by', caller));
  return true;
end
$$;

insert into kernel.write_rpcs (object) values
  ('api.cancel_invite_code(bigint)');

-- Who joined with a code, the first use first (up to 200). The name is null
-- for an account that hasn't made a profile yet, and for one waiting to be
-- deleted, whose profile no longer shows to anyone. An erased account has no
-- row, though the code still counts its use.
create function api.list_invite_uses(code_id bigint)
returns table (account_id uuid, name text, access_state text, used_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform identity.require_admin();
  return query
  select r.account_id,
         case when a.access_state <> 'deletion_pending' then m.display_name end,
         a.access_state, r.redeemed_at
  from identity.invite_redemptions r
  join identity.accounts a on a.account_id = r.account_id
  left join actors.actors p on p.account_id = r.account_id and p.kind = 'member'
  left join actors.member_profiles m on m.actor_id = p.actor_id
  where r.code_id = list_invite_uses.code_id
  order by r.redeemed_at, r.account_id
  limit 200;
end
$$;

-- The expiry, in days, the admin screen fills in for new codes.
create function api.get_invite_default_days()
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform identity.require_admin();
  return kernel.config_int('identity.invite_default_days', 14);
end
$$;

-- As in 0053, with when a code was cancelled. A new column in the result
-- means dropping the function first.
drop function api.list_invite_codes(bigint);
create function api.list_invite_codes(before_id bigint default null)
returns table (
  code_id bigint, max_uses integer, uses integer, expires_at timestamptz, created_at timestamptz,
  cancelled_at timestamptz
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
  select c.id, c.max_uses, c.uses, c.expires_at, c.created_at, c.cancelled_at
  from identity.invite_codes c
  where list_invite_codes.before_id is null or c.id < list_invite_codes.before_id
  order by c.id desc
  limit 50;
end
$$;

revoke execute on function
  api.cancel_invite_code(bigint),
  api.list_invite_uses(bigint),
  api.get_invite_default_days(),
  api.list_invite_codes(bigint)
from public, anon;
grant execute on function
  api.cancel_invite_code(bigint),
  api.list_invite_uses(bigint),
  api.get_invite_default_days(),
  api.list_invite_codes(bigint)
to authenticated;

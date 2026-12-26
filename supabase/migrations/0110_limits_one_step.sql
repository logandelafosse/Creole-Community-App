-- 0110 limits count in one step.
--
-- Writes by one account that arrive together are counted one after another:
-- moderation.admit adds one to the counter and checks the limit in the same
-- statement, and api.redeem_invite handles one try at a time per account.
-- Limits, windows and answers stay as they were.

-- As in 0090, counting in one statement.
create or replace function moderation.admit(action_kind text, body text default null)
returns moderation.admission
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  account uuid := auth.uid();
  problem text;
  suspended_until timestamptz;
  tier text;
  lim record;
  win timestamptz;
  hit record;
  result moderation.admission := ('allow', null, null)::moderation.admission;
begin
  if action_kind not in (
    'post', 'comment', 'reaction', 'message', 'profile', 'page', 'group', 'manage_group',
    'event', 'report', 'follow', 'join_group', 'claim', 'unfurl', 'suggestions',
    'claim_decision', 'moderate', 'feedback', 'photo'
  ) then
    raise exception 'kv:invalid' using detail = 'unknown action kind ' || coalesce(action_kind, 'null');
  end if;

  if account is null then
    return ('reject', 'unauthenticated', null)::moderation.admission;
  end if;

  -- Before the access state: a suspended account hears when it ends.
  select max(s.until) into suspended_until
  from moderation.sanctions s
  where s.account_id = account
    and s.kind = 'suspension'
    and s.starts_at <= now()
    and s.until > now();
  -- Once the last suspension ends, the account stays `suspended` (so
  -- participation_problem says not_active) for up to five minutes, until
  -- moderation.end_suspensions reinstates it.
  if suspended_until is not null then
    return ('reject', 'suspended', suspended_until)::moderation.admission;
  end if;

  problem := identity.participation_problem(account);
  if problem is not null then
    return ('reject', problem, null)::moderation.admission;
  end if;

  tier := moderation.trust_tier(account);
  select * into lim from moderation.limit_for(action_kind, tier);
  if found then
    win := to_timestamp(
      floor(extract(epoch from now()) / lim.period_seconds) * lim.period_seconds);
    -- Count the write and check the limit in one statement: a second write
    -- waits here for the first to finish, then adds to the count it left. No
    -- row comes back once the limit is reached. The count rolls back with the
    -- write if the write fails.
    insert into moderation.rate_counters as c
      (account_id, action_kind, window_start, period_seconds, count)
    select account, admit.action_kind, win, lim.period_seconds, 1
    where lim.max_count > 0
    on conflict on constraint rate_counters_pkey
    do update set count = c.count + 1 where c.count < lim.max_count;
    if not found then
      return ('reject', 'rate_limited', win + make_interval(secs => lim.period_seconds))
        ::moderation.admission;
    end if;
  end if;

  if body is not null then
    select * into hit from moderation.filter_match(body);
    if found and hit.list = 'block' then
      return ('reject', 'blocked_term', null)::moderation.admission;
    elsif found then
      result := ('hold', 'held_term', null)::moderation.admission;
    end if;
  end if;

  if result.decision = 'allow' and tier = 'low' and action_kind in ('post', 'comment') then
    result := ('hold', 'held_for_review', null)::moderation.admission;
  end if;

  return result;
end
$$;

-- As in 0099, locking the account's row first.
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
  -- One try at a time per account, so the count of tries below is exact.
  select a.access_state into caller_state
  from identity.accounts a
  where a.account_id = caller
  for update;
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

-- 0015 rate limits and trust tiers (K39).
--
-- admit() now counts each write it lets through, per account, action kind
-- and fixed time window, and refuses with `rate_limited` and the window's end
-- once the limit for the account's trust tier is reached.
--
-- Trust tiers:
--   low       a warning or suspension within moderation.low_tier_days
--   new       the account is younger than moderation.new_account_days
--   standard  everyone else
-- Accounts in `low` also have posts and comments held for review.
--
-- Limits are kernel.config rows named moderation.limit_<action>_<tier> with
-- value {"count": n, "period_seconds": s}. An action with no row for a tier
-- has no limit. All values below are placeholders until Logan sets them
-- (K40); changing a row changes the limit without a migration.

insert into kernel.config (key, value) values
  ('moderation.new_account_days', '7'),
  ('moderation.low_tier_days', '30'),
  ('moderation.limit_post_new', '{"count": 10, "period_seconds": 86400}'),
  ('moderation.limit_post_standard', '{"count": 50, "period_seconds": 86400}'),
  ('moderation.limit_post_low', '{"count": 5, "period_seconds": 86400}'),
  ('moderation.limit_comment_new', '{"count": 30, "period_seconds": 86400}'),
  ('moderation.limit_comment_standard', '{"count": 200, "period_seconds": 86400}'),
  ('moderation.limit_comment_low', '{"count": 20, "period_seconds": 86400}'),
  ('moderation.limit_message_new', '{"count": 50, "period_seconds": 86400}'),
  ('moderation.limit_message_standard', '{"count": 300, "period_seconds": 86400}'),
  ('moderation.limit_message_low', '{"count": 30, "period_seconds": 86400}'),
  ('moderation.limit_follow_new', '{"count": 50, "period_seconds": 86400}'),
  ('moderation.limit_follow_standard', '{"count": 200, "period_seconds": 86400}'),
  ('moderation.limit_follow_low', '{"count": 50, "period_seconds": 86400}'),
  ('moderation.limit_report_new', '{"count": 10, "period_seconds": 86400}'),
  ('moderation.limit_report_standard', '{"count": 30, "period_seconds": 86400}'),
  ('moderation.limit_report_low', '{"count": 10, "period_seconds": 86400}'),
  ('moderation.limit_profile_new', '{"count": 20, "period_seconds": 3600}'),
  ('moderation.limit_profile_standard', '{"count": 20, "period_seconds": 3600}'),
  ('moderation.limit_profile_low', '{"count": 10, "period_seconds": 3600}')
on conflict (key) do nothing;

create table moderation.rate_counters (
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  action_kind text not null,
  window_start timestamptz not null,
  period_seconds integer not null check (period_seconds > 0),
  count integer not null default 0 check (count >= 0),
  primary key (account_id, action_kind, window_start, period_seconds)
);
create index rate_counters_window on moderation.rate_counters (window_start);

alter table moderation.rate_counters enable row level security;
revoke all on moderation.rate_counters from public, anon, authenticated;
grant select, insert, update, delete on moderation.rate_counters to service_role;

create function moderation.trust_tier(account uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (
      select from moderation.sanctions s
      where s.account_id = trust_tier.account
        and s.created_at > now() - make_interval(
          days => kernel.config_int('moderation.low_tier_days', 30))
    ) then 'low'
    when exists (
      select from identity.accounts a
      where a.account_id = trust_tier.account
        and a.created_at > now() - make_interval(
          days => kernel.config_int('moderation.new_account_days', 7))
    ) then 'new'
    else 'standard'
  end
$$;

-- The limit for an action and tier, or null for none.
create function moderation.limit_for(action_kind text, tier text)
returns table (max_count integer, period_seconds integer)
language sql
stable
security definer
set search_path = ''
as $$
  select (v ->> 'count')::integer, (v ->> 'period_seconds')::integer
  from (select kernel.config('moderation.limit_' || limit_for.action_kind || '_' || limit_for.tier) as v) c
  where jsonb_typeof(v) = 'object'
    and (v ->> 'count') ~ '^\d+$'
    and (v ->> 'period_seconds') ~ '^[1-9]\d*$'
$$;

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
  used integer;
  hit record;
  result moderation.admission := ('allow', null, null)::moderation.admission;
begin
  if action_kind not in (
    'post', 'comment', 'message', 'profile', 'page', 'group', 'event',
    'report', 'follow', 'join_group', 'claim', 'unfurl'
  ) then
    raise exception 'kv:invalid' using detail = 'unknown action kind ' || coalesce(action_kind, 'null');
  end if;

  if account is null then
    return ('reject', 'unauthenticated', null)::moderation.admission;
  end if;

  problem := identity.participation_problem(account);
  if problem is not null then
    return ('reject', problem, null)::moderation.admission;
  end if;

  select max(s.until) into suspended_until
  from moderation.sanctions s
  where s.account_id = account
    and s.kind = 'suspension'
    and s.starts_at <= now()
    and s.until > now();
  if suspended_until is not null then
    return ('reject', 'suspended', suspended_until)::moderation.admission;
  end if;

  tier := moderation.trust_tier(account);
  select * into lim from moderation.limit_for(action_kind, tier);
  if found then
    win := to_timestamp(
      floor(extract(epoch from now()) / lim.period_seconds) * lim.period_seconds);
    select c.count into used
    from moderation.rate_counters c
    where c.account_id = account and c.action_kind = admit.action_kind
      and c.window_start = win and c.period_seconds = lim.period_seconds;
    if coalesce(used, 0) >= lim.max_count then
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

  -- Count the write. It rolls back with the write if the write fails.
  if lim.max_count is not null then
    insert into moderation.rate_counters as c
      (account_id, action_kind, window_start, period_seconds, count)
    values (account, admit.action_kind, win, lim.period_seconds, 1)
    on conflict on constraint rate_counters_pkey
    do update set count = c.count + 1;
  end if;

  return result;
end
$$;

-- Daily: drop counters whose window has ended.
create function moderation.prune_rate_counters()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  run_id bigint := kernel.start_job('moderation_prune_rate_counters');
  gone integer;
begin
  delete from moderation.rate_counters c
  where c.window_start + make_interval(secs => c.period_seconds) < now();
  get diagnostics gone = row_count;
  perform kernel.finish_job(run_id, 'ok', jsonb_build_object('deleted', gone));
  return gone;
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-moderation-prune-rate-counters', '30 9 * * *',
                          'select moderation.prune_rate_counters()');
  end if;
end
$$;

revoke execute on function
  moderation.trust_tier(uuid),
  moderation.limit_for(text, text),
  moderation.prune_rate_counters()
from public, anon, authenticated;
grant execute on function moderation.prune_rate_counters() to service_role;

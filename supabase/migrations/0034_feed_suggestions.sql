-- 0034 onboarding suggestions (K59, US-08).
--
-- feed.feed_suggestions holds the pages and groups an admin picks for the
-- sign-up suggestions step, in the admin's order (sort). kind 'actor' is a
-- page (never a member actor) and kind 'group' a group; either may hold any
-- suggestion (decision K60's default). No row is seeded here: the US-08 names
-- are Kouri-Vini text, which agents may not write (ADR 0007), so an admin sets
-- the list with set_suggestions, or the seed step (K99) does.
--
-- "The Nouzòt page is not suggested" is left to whoever sets the list: no
-- column marks a source's own page yet (actors.pages.source marks pages a
-- source imported into the directory, not the source's page; sources bind
-- their pages in sources.sources, K75), so the rule can't be checked here.
--
-- get_suggestions: for members who may take part (the gate's suggestions step
-- comes after the account is active). Each row is the target's card with the
-- caller's state: following or not for a page; role, or a pending request,
-- for a group. A hidden or inactive page, a page blocked either way or muted,
-- and a deleted group are left out. A read: no row locks (PostgREST runs it
-- read-only).
--
-- set_suggestions: admins only. Replaces the whole list in the given order.
-- Each target must exist and be active: an unknown kind, a member actor, a
-- duplicate or a malformed entry is kv:invalid; a missing or gone target is
-- kv:not_found. At most feed.suggestions_max targets. Emits suggestions.set.
--
-- The gate step (K32's design: the app adds steps after identity's, as the
-- profile step does): suggestions_due says whether the caller still has it to
-- do; finish_suggestions records Skip or Continue once and emits
-- suggestions.finished. Accounts already active when this runs have it done.
--
-- Both writes pass moderation.admit under their own action kind,
-- 'suggestions', which has no limit rows, so it is not rate-limited.

insert into kernel.config (key, value) values ('feed.suggestions_max', '20')
on conflict (key) do nothing;

-- Tables -----------------------------------------------------------------------------

create table feed.feed_suggestions (
  kind text not null check (kind in ('actor', 'group')),
  ref_id uuid not null,
  sort integer not null unique,
  primary key (kind, ref_id)
);

create table feed.suggestions_done (
  account_id uuid primary key references identity.accounts (account_id) on delete cascade,
  done_at timestamptz not null default now()
);

-- RLS on with no policies: every read and write goes through the functions below.
alter table feed.feed_suggestions enable row level security;
alter table feed.suggestions_done enable row level security;

revoke all on feed.feed_suggestions, feed.suggestions_done from public, anon, authenticated;
grant select, insert, update, delete on feed.feed_suggestions, feed.suggestions_done
to service_role;

insert into feed.suggestions_done (account_id)
select a.account_id from identity.accounts a
where a.access_state in ('active', 'suspended', 'deletion_pending');

-- Let admit take the suggestion writes under their own kind (body as in 0033).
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
    'post', 'comment', 'reaction', 'message', 'profile', 'page', 'group', 'manage_group',
    'event', 'report', 'follow', 'join_group', 'claim', 'unfurl', 'suggestions'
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

-- Module functions -------------------------------------------------------------------

create function feed.get_suggestions(account uuid)
returns table (
  kind text, ref_id uuid, sort integer, name text, description text, photo_media_id uuid,
  visibility text, join_policy text, member_count integer, following boolean, my_role text,
  requested boolean
)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid;
begin
  perform identity.require_participant(get_suggestions.account);
  me := actors.actor_of(get_suggestions.account);
  return query
  select x.* from (
    select s.kind, s.ref_id, s.sort, p.name, p.description, null::uuid, null::text, null::text,
           null::integer, graph.follows(me, a.actor_id), null::text, null::boolean
    from feed.feed_suggestions s
    join actors.actors a on a.actor_id = s.ref_id and a.kind = 'page' and a.status = 'active'
    join actors.pages p on p.actor_id = a.actor_id
    where s.kind = 'actor'
      and not moderation.is_hidden('profile', a.actor_id)
      and not graph.hidden_between(me, a.actor_id)
    union all
    select s.kind, s.ref_id, s.sort, g.name, g.description, g.photo_media_id, g.visibility,
           g.join_policy, groups.member_count(g.group_id), null::boolean, m.role,
           exists (select from groups.join_requests r
                   where r.group_id = g.group_id and r.actor_id = me and r.state = 'pending')
    from feed.feed_suggestions s
    join groups.groups g on g.group_id = s.ref_id and g.state = 'active'
    left join groups.memberships m on m.group_id = g.group_id and m.actor_id = me
    where s.kind = 'group'
  ) x
  order by x.sort;
end
$$;

create function feed.set_suggestions(account uuid, refs jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  item jsonb;
  target uuid;
  saved integer;
begin
  perform moderation.require(moderation.admit('suggestions'));
  if not identity.has_role(set_suggestions.account, 'admin') then
    raise exception 'kv:forbidden';
  end if;

  if set_suggestions.refs is null or jsonb_typeof(set_suggestions.refs) <> 'array'
     or jsonb_array_length(set_suggestions.refs)
        > kernel.config_int('feed.suggestions_max', 20) then
    raise exception 'kv:invalid';
  end if;

  -- One writer at a time, taken before the targets are checked so none changes
  -- between the check and the insert: the list is replaced whole.
  lock table feed.feed_suggestions in exclusive mode;

  for item in select e from jsonb_array_elements(set_suggestions.refs) e loop
    if jsonb_typeof(item) <> 'object'
       or (select array_agg(k order by k) from jsonb_object_keys(item) k)
          is distinct from array['id', 'kind']
       or coalesce(item ->> 'kind', '') not in ('actor', 'group')
       or coalesce(item ->> 'id', '')
          !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'kv:invalid';
    end if;
    target := (item ->> 'id')::uuid;
    if item ->> 'kind' = 'actor' then
      if exists (select from actors.actors a where a.actor_id = target and a.kind = 'member') then
        raise exception 'kv:invalid';
      end if;
      if not exists (
        select from actors.actors a
        where a.actor_id = target and a.kind = 'page' and a.status = 'active') then
        raise exception 'kv:not_found';
      end if;
    elsif not exists (
      select from groups.groups g where g.group_id = target and g.state = 'active') then
      raise exception 'kv:not_found';
    end if;
  end loop;

  if (select count(distinct (e ->> 'kind', (e ->> 'id')::uuid))
      from jsonb_array_elements(set_suggestions.refs) e)
     <> jsonb_array_length(set_suggestions.refs) then
    raise exception 'kv:invalid';
  end if;

  delete from feed.feed_suggestions;
  insert into feed.feed_suggestions (kind, ref_id, sort)
  select e ->> 'kind', (e ->> 'id')::uuid, n::integer
  from jsonb_array_elements(set_suggestions.refs) with ordinality as t(e, n);
  get diagnostics saved = row_count;

  perform kernel.emit('suggestions.set', jsonb_build_object(
    'changed_by', set_suggestions.account, 'count', saved));
  return saved;
end
$$;

-- True while the account has the gate's suggestions step to do.
create function feed.suggestions_due(account uuid)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
begin
  perform identity.require_participant(suggestions_due.account);
  return not exists (
    select from feed.suggestions_done d where d.account_id = suggestions_due.account);
end
$$;

-- Skip or Continue on the suggestions step. Finishing again changes nothing.
create function feed.finish_suggestions(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  added integer;
begin
  perform moderation.require(moderation.admit('suggestions'));
  insert into feed.suggestions_done (account_id) values (finish_suggestions.account)
  on conflict do nothing;
  get diagnostics added = row_count;
  if added > 0 then
    perform kernel.emit('suggestions.finished', jsonb_build_object(
      'actor_id', actors.actor_of(finish_suggestions.account)));
  end if;
end
$$;

revoke execute on function
  feed.get_suggestions(uuid), feed.set_suggestions(uuid, jsonb), feed.suggestions_due(uuid),
  feed.finish_suggestions(uuid)
from public, anon, authenticated;
grant execute on function
  feed.get_suggestions(uuid), feed.set_suggestions(uuid, jsonb), feed.suggestions_due(uuid),
  feed.finish_suggestions(uuid)
to service_role;

-- api ---------------------------------------------------------------------------------

-- set_suggestions is a write by its name; finish_suggestions is registered here.
insert into kernel.write_rpcs (object) values
  ('api.finish_suggestions()'),
  ('feed.finish_suggestions(uuid)')
on conflict do nothing;

create function api.get_suggestions()
returns table (
  kind text, ref_id uuid, sort integer, name text, description text, photo_media_id uuid,
  visibility text, join_policy text, member_count integer, following boolean, my_role text,
  requested boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from feed.get_suggestions(auth.uid());
end
$$;

create function api.set_suggestions(refs jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return feed.set_suggestions(auth.uid(), set_suggestions.refs);
end
$$;

create function api.suggestions_due()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return feed.suggestions_due(auth.uid());
end
$$;

create function api.finish_suggestions()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform feed.finish_suggestions(auth.uid());
end
$$;

revoke execute on function
  api.get_suggestions(), api.set_suggestions(jsonb), api.suggestions_due(),
  api.finish_suggestions()
from public, anon, authenticated;
grant execute on function
  api.get_suggestions(), api.set_suggestions(jsonb), api.suggestions_due(),
  api.finish_suggestions()
to authenticated, service_role;

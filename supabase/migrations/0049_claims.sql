-- 0049 page claims (K81): a real owner takes over their page, with a
-- moderator's approval (spec 4.4).
--
-- * A member claims an active organization page (one with an organization
--   type) that has no manager, with a proof text and up to
--   actors.claim_max_photos photos of purpose 'claim' (the private claims
--   bucket, 0011). One pending claim per member and page. The claim passes
--   moderation.admit('claim', proof) and emits claim.submitted with the
--   moderators as recipients.
-- * Claims and proof are read by the claimant (api.my_claims, RLS) and by
--   moderators (api.list_claims, oldest first); nobody else.
-- * A moderator decides with api.decide_claim (admit kind claim_decision, so
--   it doesn't use up their own claims). Approval makes the claimant
--   the page's manager and marks the page claimed, so a source sync no longer
--   overwrites what managers set (actors.upsert_organization). Other pending
--   claims for that page are rejected. Each decision is written to the
--   moderation log against the page (subject type 'profile', which covers
--   pages) and emits claim.decided to the claimant. The moderator is
--   never named to the claimant.
-- * The moderation log (moderation.actions, moderation.log_action) starts
--   here with what claims need; K87 adds the other actions and the views.
-- * Notifications: claim_submitted and claim_decided. A claim notification
--   names the page as its actor and the claim as its subject; it reaches its
--   recipients, and stays in their list, whatever their blocks and mutes.
--   claim_submitted goes only to accounts that still moderate.

-- Claim limits are placeholders until Logan sets them (K40), as in 0015.
-- claim_decision, a moderator's decision, has no limit rows: no limit.
insert into kernel.config (key, value) values
  ('actors.claim_max_photos', '4'),
  ('moderation.limit_claim_new', '{"count": 3, "period_seconds": 86400}'),
  ('moderation.limit_claim_standard', '{"count": 5, "period_seconds": 86400}'),
  ('moderation.limit_claim_low', '{"count": 1, "period_seconds": 86400}')
on conflict (key) do nothing;

-- Let admit take moderators' claim decisions under their own kind, so they
-- don't count against the moderator's own claims (body as in 0034).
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
    'event', 'report', 'follow', 'join_group', 'claim', 'unfurl', 'suggestions',
    'claim_decision'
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


-- The moderation log ----------------------------------------------------------------

-- Append only: no role may update or delete a row.
create table moderation.actions (
  action_id bigint generated always as identity primary key,
  -- Who acted; the row stays when their account goes.
  actor_account_id uuid references identity.accounts (account_id) on delete set null,
  scope_kind text not null references moderation.scopes (kind),
  scope_id uuid,
  action text not null check (action ~ '^[a-z][a-z_]*$'),
  subject_type text not null references moderation.subject_types (type),
  subject_id uuid not null,
  note text check (length(note) <= 1000),
  created_at timestamptz not null default now()
);
create index actions_subject on moderation.actions (subject_type, subject_id);

alter table moderation.actions enable row level security;
revoke all on moderation.actions from public, anon, authenticated, service_role;
grant select, insert on moderation.actions to service_role;

-- Record one moderation action; returns its id. Callers check authority first.
create function moderation.log_action(
  account uuid, scope_kind text, scope_id uuid, action text, subject_type text,
  subject_id uuid, note text default null
)
returns bigint
language sql
security definer
set search_path = ''
as $$
  insert into moderation.actions
    (actor_account_id, scope_kind, scope_id, action, subject_type, subject_id, note)
  values (log_action.account, log_action.scope_kind, log_action.scope_id, log_action.action,
          log_action.subject_type, log_action.subject_id, log_action.note)
  returning action_id
$$;

revoke execute on function moderation.log_action(uuid, text, uuid, text, text, uuid, text)
from public, anon, authenticated;
grant execute on function moderation.log_action(uuid, text, uuid, text, text, uuid, text)
to service_role;

-- Claims ----------------------------------------------------------------------------

create table actors.claims (
  claim_id uuid primary key default gen_random_uuid(),
  page_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  proof_text text not null check (length(btrim(proof_text)) between 1 and 2000),
  -- Media of purpose 'claim'; registered in media.referrers below.
  proof_media_ids uuid[] not null default '{}',
  state text not null default 'pending' check (state in ('pending', 'approved', 'rejected')),
  decided_by uuid references identity.accounts (account_id) on delete set null,
  -- The moderator's note to the claimant.
  note text check (length(note) <= 1000),
  decided_at timestamptz,
  -- clock_timestamp keeps claims in the order they were made.
  created_at timestamptz not null default clock_timestamp(),
  check ((state = 'pending') = (decided_at is null))
);
create unique index claims_one_pending
  on actors.claims (page_actor_id, account_id) where state = 'pending';
create index claims_queue on actors.claims (created_at, claim_id) where state = 'pending';
create index claims_account on actors.claims (account_id);

insert into media.referrers values ('actors', 'claims', 'proof_media_ids');

alter table actors.claims enable row level security;
-- The claimant reads their own claims; moderators read through api.list_claims.
create policy claims_own on actors.claims
  for select to authenticated using (account_id = (select auth.uid()));
revoke all on actors.claims from public, anon, authenticated;
grant select on actors.claims to authenticated;
grant select, insert, update, delete on actors.claims to service_role;

-- Module functions -------------------------------------------------------------------

-- Claim a page; returns the claim's id.
create function actors.submit_claim(account uuid, page uuid, proof_text text, media_ids uuid[])
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  proof text := btrim(submit_claim.proof_text);
  ids uuid[] := coalesce(submit_claim.media_ids, '{}');
  new_claim uuid;
begin
  perform identity.require_participant(submit_claim.account);
  perform moderation.require(moderation.admit('claim', proof));

  if not exists (
    select from actors.actors a
    where a.actor_id = submit_claim.page and a.kind = 'page' and a.status = 'active'
  ) or moderation.is_hidden('profile', submit_claim.page) then
    raise exception 'kv:not_found';
  end if;
  if cardinality(ids) > kernel.config_int('actors.claim_max_photos', 4) then
    raise exception 'kv:too_many_photos';
  end if;
  if coalesce(proof, '') = '' or length(proof) > 2000
     or exists (select from actors.pages p
                where p.actor_id = submit_claim.page and p.organization_type is null)
     or (select count(distinct m.media_id) from media.media m
         where m.media_id = any (ids) and m.owner_account_id = submit_claim.account
           and m.purpose = 'claim') <> cardinality(ids) then
    raise exception 'kv:invalid';
  end if;
  if exists (select from actors.pages p where p.actor_id = submit_claim.page and p.claimed)
     or exists (select from actors.page_roles r where r.page_actor_id = submit_claim.page)
     or exists (select from actors.claims c
                where c.page_actor_id = submit_claim.page
                  and c.account_id = submit_claim.account and c.state = 'pending') then
    raise exception 'kv:conflict';
  end if;

  insert into actors.claims (page_actor_id, account_id, proof_text, proof_media_ids)
  values (submit_claim.page, submit_claim.account, proof, ids)
  returning claim_id into new_claim;

  perform kernel.emit('claim.submitted', jsonb_build_object(
    'claim_id', new_claim,
    'page_id', submit_claim.page,
    'recipients', coalesce((
      select jsonb_agg(distinct jsonb_build_object('account', r.account_id, 'role', 'moderator'))
      from identity.roles r
      where r.role in ('moderator', 'admin') and r.account_id <> submit_claim.account
    ), '[]'::jsonb)));
  return new_claim;
exception
  when unique_violation then
    raise exception 'kv:conflict';
end
$$;

-- Pending claims, oldest first, 30 to a page; moderators only. `cursor` is
-- the next_cursor of the last row already shown.
create function actors.list_claims(account uuid, cursor text default null)
returns table (
  claim_id uuid, page_id uuid, page_name text, claimant_actor_id uuid, claimant_name text,
  proof_text text, proof_media_ids uuid[], created_at timestamptz, next_cursor text
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  page_size constant integer := 30;
  after_at timestamptz;
  after_id uuid;
  ids uuid[];
  more boolean;
begin
  perform identity.require_participant(list_claims.account);
  if not moderation.global_authority(list_claims.account, null) then
    raise exception 'kv:forbidden';
  end if;
  if list_claims.cursor is not null then
    select c.name_key::timestamptz, c.id into after_at, after_id
    from actors.decode_cursor(list_claims.cursor) c;
  end if;

  ids := array(
    select c.claim_id from actors.claims c
    where c.state = 'pending'
      and (after_id is null or (c.created_at, c.claim_id) > (after_at, after_id))
    order by c.created_at, c.claim_id
    limit page_size + 1);
  more := cardinality(ids) > page_size;
  ids := ids[1:page_size];

  return query
  select c.claim_id, c.page_actor_id, p.name, a.actor_id, m.display_name,
         c.proof_text, c.proof_media_ids, c.created_at,
         case when more and u.ord = page_size
           then actors.encode_cursor(c.created_at::text, c.claim_id) end
  from unnest(ids) with ordinality u (claim_id, ord)
  join actors.claims c on c.claim_id = u.claim_id
  join actors.pages p on p.actor_id = c.page_actor_id
  left join actors.actors a on a.account_id = c.account_id
  left join actors.member_profiles m on m.actor_id = a.actor_id
  order by u.ord;
exception
  when invalid_datetime_format or datetime_field_overflow then
    raise exception 'kv:invalid';
end
$$;

-- Approve or reject a pending claim; moderators only.
create function actors.decide_claim(account uuid, claim uuid, approve boolean, note text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  c actors.claims;
  msg text := nullif(btrim(decide_claim.note), '');
  page_id uuid;
  other record;
begin
  perform identity.require_participant(decide_claim.account);
  perform moderation.require(moderation.admit('claim_decision', msg));
  if not moderation.global_authority(decide_claim.account, null) then
    raise exception 'kv:forbidden';
  end if;
  if decide_claim.approve is null or length(msg) > 1000 then
    raise exception 'kv:invalid';
  end if;

  -- The page is locked before its claims, so two decisions on one page wait
  -- for each other instead of deadlocking.
  select x.page_actor_id into page_id from actors.claims x where x.claim_id = decide_claim.claim;
  if page_id is null then
    raise exception 'kv:not_found';
  end if;
  perform from actors.pages p where p.actor_id = page_id for update;
  select * into c from actors.claims x where x.claim_id = decide_claim.claim for update;
  if c.claim_id is null then
    raise exception 'kv:not_found';
  end if;
  if c.state <> 'pending' then
    raise exception 'kv:already_decided';
  end if;
  -- Another moderator decides a moderator's own claim.
  if c.account_id = decide_claim.account then
    raise exception 'kv:forbidden';
  end if;

  if decide_claim.approve then
    if exists (select from actors.pages p where p.actor_id = c.page_actor_id and p.claimed)
       or exists (select from actors.page_roles r where r.page_actor_id = c.page_actor_id) then
      raise exception 'kv:conflict';
    end if;
    -- The page went or was hidden, or the claimant can no longer take part.
    if not exists (select from actors.actors a
                   where a.actor_id = c.page_actor_id and a.status = 'active')
       or moderation.is_hidden('profile', c.page_actor_id)
       or not identity.can_participate(c.account_id)
       or exists (select from moderation.sanctions s
                  where s.account_id = c.account_id and s.kind = 'suspension'
                    and s.starts_at <= now() and s.until > now()) then
      raise exception 'kv:invalid_transition';
    end if;
    insert into actors.page_roles (page_actor_id, account_id)
    values (c.page_actor_id, c.account_id);
    update actors.pages p set claimed = true, updated_at = now()
    where p.actor_id = c.page_actor_id;
  end if;

  update actors.claims x
  set state = case when decide_claim.approve then 'approved' else 'rejected' end,
      decided_by = decide_claim.account, note = msg, decided_at = now()
  where x.claim_id = c.claim_id;
  perform moderation.log_action(decide_claim.account, 'global', null,
    case when decide_claim.approve then 'approve_claim' else 'reject_claim' end,
    'profile', c.page_actor_id, msg);
  perform kernel.emit('claim.decided', jsonb_build_object(
    'claim_id', c.claim_id, 'page_id', c.page_actor_id, 'approved', decide_claim.approve,
    'recipients', jsonb_build_array(jsonb_build_object('account', c.account_id, 'role', 'claimant'))));

  -- The page has a manager now: the other claims for it can't be approved.
  if decide_claim.approve then
    for other in
      update actors.claims x
      set state = 'rejected', decided_by = decide_claim.account, decided_at = now()
      where x.page_actor_id = c.page_actor_id and x.state = 'pending'
      returning x.claim_id, x.account_id
    loop
      perform moderation.log_action(decide_claim.account, 'global', null, 'reject_claim',
        'profile', c.page_actor_id, null);
      perform kernel.emit('claim.decided', jsonb_build_object(
        'claim_id', other.claim_id, 'page_id', c.page_actor_id, 'approved', false,
        'recipients', jsonb_build_array(
          jsonb_build_object('account', other.account_id, 'role', 'claimant'))));
    end loop;
  end if;
end
$$;

revoke execute on function
  actors.submit_claim(uuid, uuid, text, uuid[]), actors.list_claims(uuid, text),
  actors.decide_claim(uuid, uuid, boolean, text)
from public, anon, authenticated;
grant execute on function
  actors.submit_claim(uuid, uuid, text, uuid[]), actors.list_claims(uuid, text),
  actors.decide_claim(uuid, uuid, boolean, text)
to service_role;

-- Notifications ---------------------------------------------------------------------

insert into notifications.notification_types (type, default_on) values
  ('claim_submitted', true), ('claim_decided', true);

-- As in 0038, with claim.submitted and claim.decided.
create or replace function notifications.deliver(event_id bigint)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  ev kernel.domain_events;
  p jsonb;
  kind text;
  actor uuid;
  s_type text;
  s_id uuid;
  args jsonb;
  -- Claims name the page as actor and reach every recipient.
  is_claim boolean;
  made integer;
begin
  select e.* into ev from kernel.domain_events e where e.id = deliver.event_id;
  if ev.id is null then
    return 0;
  end if;
  p := ev.payload;
  is_claim := ev.event_type in ('claim.submitted', 'claim.decided');

  case ev.event_type
    when 'message.sent' then
      kind := 'new_message'; actor := p->>'sender_actor_id';
      s_type := 'conversation'; s_id := p->>'conversation_id';
      args := jsonb_build_object('conversation_id', s_id, 'message_id', p->'message_id');
    when 'comment.created' then
      kind := 'reply'; actor := p->>'author_actor_id';
      s_type := 'post'; s_id := p->>'post_id';
      args := jsonb_build_object('post_id', s_id, 'comment_id', p->'comment_id');
    -- A followed page has no account and its managers are not told (v1), so
    -- following a page notifies nobody.
    when 'follow.created' then
      kind := 'new_follower'; actor := p->>'follower_actor_id';
      s_type := 'actor'; s_id := p->>'followee_actor_id';
      args := '{}'::jsonb;
    when 'group.join_requested' then
      kind := 'join_request'; actor := p->>'actor_id';
      s_type := 'group'; s_id := p->>'group_id';
      args := jsonb_build_object('group_id', s_id, 'request_id', p->'request_id');
    when 'claim.submitted' then
      kind := 'claim_submitted'; actor := p->>'page_id';
      s_type := 'claim'; s_id := p->>'claim_id';
      args := jsonb_build_object('claim_id', s_id, 'page_id', actor);
    when 'claim.decided' then
      kind := 'claim_decided'; actor := p->>'page_id';
      s_type := 'claim'; s_id := p->>'claim_id';
      args := jsonb_build_object('claim_id', s_id, 'page_id', actor,
        'result', case when (p->>'approved')::boolean then 'approved' else 'rejected' end);
    else
      return 0;
  end case;
  insert into notifications.delivered_events (event_id) values (ev.id) on conflict do nothing;
  if not found then
    return 0;
  end if;

  with r as (
    select r.account
    from (
      select (x->>'account')::uuid as account
      from jsonb_array_elements(coalesce(p->'recipients', '[]'::jsonb)) x
      union
      -- A page actor has no account (null), so it is dropped below.
      select a.account_id
      from jsonb_array_elements_text(coalesce(p->'recipient_actor_ids', '[]'::jsonb)) x
      join actors.actors a on a.actor_id = x::uuid
    ) r
    where r.account is not null
      and actors.actor_of(r.account) is not null
      and (is_claim or (
        actors.actor_of(r.account) is distinct from actor
        and not actors.can_act_as(r.account, actor)
        and not coalesce(graph.hidden_between(actors.actor_of(r.account), actor), true)))
      and notifications.is_on(r.account, kind)
      and case ev.event_type
        when 'comment.created' then
          content.target_open_to(r.account, 'comment', (p->>'comment_id')::uuid)
        when 'group.join_requested' then groups.is_organizer(r.account, s_id)
        when 'claim.submitted' then moderation.global_authority(r.account, null)
        else true
      end
  ),
  -- An unseen row from the same actor about the same subject in the window
  -- takes the new event's time and ids; a seen one is left for a new row.
  folded as (
    update notifications.notifications n
    set created_at = clock_timestamp(), params = args
    from r
    where n.recipient_account_id = r.account and n.type = kind and n.seen_at is null
      and n.subject_type is not distinct from s_type and n.subject_id is not distinct from s_id
      and n.actor_id is not distinct from actor
      and n.created_at > now() - make_interval(
        secs => kernel.config_int('notifications.dedupe_seconds', 600))
    returning n.recipient_account_id
  )
  insert into notifications.notifications
    (recipient_account_id, type, params, actor_id, subject_type, subject_id)
  select r.account, kind, args, actor, s_type, s_id
  from r
  where r.account not in (select f.recipient_account_id from folded f);
  get diagnostics made = row_count;
  return made;
end
$$;

-- As in 0038, but a claim notification shows whatever the reader's blocks and
-- mutes, as deliver sent it.
create or replace function notifications.list_notifications(
  account uuid, cursor_at timestamptz, cursor_id uuid
)
returns table (
  notification_id uuid, type text, params jsonb, actor_id uuid, subject_type text,
  subject_id uuid, seen_at timestamptz, created_at timestamptz
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  me uuid := actors.actor_of(list_notifications.account);
begin
  perform identity.require_participant(list_notifications.account);
  if (list_notifications.cursor_at is null) <> (list_notifications.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;
  return query
  select n.notification_id, n.type, n.params, n.actor_id, n.subject_type, n.subject_id,
    n.seen_at, n.created_at
  from notifications.notifications n
  where n.recipient_account_id = list_notifications.account
    and (n.actor_id is null or n.type in ('claim_submitted', 'claim_decided')
         or not coalesce(graph.hidden_between(me, n.actor_id), false))
    and (list_notifications.cursor_at is null
         or (n.created_at, n.notification_id)
            < (list_notifications.cursor_at, list_notifications.cursor_id))
  order by n.created_at desc, n.notification_id desc
  limit 20;
end
$$;

-- api ---------------------------------------------------------------------------------

insert into kernel.write_rpcs (object) values
  ('api.submit_claim(uuid,text,uuid[])'),
  ('actors.submit_claim(uuid,uuid,text,uuid[])'),
  ('api.decide_claim(uuid,boolean,text)'),
  ('actors.decide_claim(uuid,uuid,boolean,text)')
on conflict do nothing;

create function api.submit_claim(page uuid, proof_text text, media_ids uuid[] default '{}')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return actors.submit_claim(
    auth.uid(), submit_claim.page, submit_claim.proof_text, submit_claim.media_ids);
end
$$;

create function api.list_claims(cursor text default null)
returns table (
  claim_id uuid, page_id uuid, page_name text, claimant_actor_id uuid, claimant_name text,
  proof_text text, proof_media_ids uuid[], created_at timestamptz, next_cursor text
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
  return query select * from actors.list_claims(auth.uid(), list_claims.cursor);
end
$$;

create function api.decide_claim(claim uuid, approve boolean, note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform actors.decide_claim(
    auth.uid(), decide_claim.claim, decide_claim.approve, decide_claim.note);
end
$$;

-- The caller's own claims, newest first: state and the moderator's note.
create view api.my_claims with (security_invoker = true) as
select c.claim_id, c.page_actor_id as page_id, c.state, c.note, c.created_at, c.decided_at
from actors.claims c
where c.account_id = (select auth.uid());

revoke execute on function
  api.submit_claim(uuid, text, uuid[]), api.list_claims(text),
  api.decide_claim(uuid, boolean, text)
from public, anon, authenticated;
grant execute on function
  api.submit_claim(uuid, text, uuid[]), api.list_claims(text),
  api.decide_claim(uuid, boolean, text)
to authenticated, service_role;
revoke all on api.my_claims from public, anon, authenticated;
grant select on api.my_claims to authenticated, service_role;

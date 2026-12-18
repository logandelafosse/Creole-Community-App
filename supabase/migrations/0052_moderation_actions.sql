-- 0052 moderation actions, the log, sanctions and the queue (K87, spec 4.7).
--
-- * api.act(case_or_subject, action, note, until) takes {"case_id"} or
--   {"subject_type", "subject_id"} and one of hide, restore, warn, suspend,
--   dismiss. A note is required. Authority is checked against the subject's
--   scope (the case's, else the type's scope_fn) through moderation.scopes:
--   global moderators act anywhere, an organizer hides, restores and
--   dismisses in their own group; only global moderators warn or suspend.
--   Nobody acts on, or reads the case of, a subject they own. A global
--   moderator's action is logged at global scope (the authority used), and
--   only global authority restores what a global action last hid. Admins
--   are not warned or suspended.
-- * hide and restore go through moderation.hidden_subjects and the type's
--   set_hidden_fn, and emit content.hidden / content.restored when the state
--   changes. Acting on an open case closes it (dismiss: dismissed, else
--   resolved; case.closed), so it leaves the queue at once. Acting on a
--   subject with an open case closes that case. A closed case can still take
--   a hide, restore, warn or suspend (hide, then warn the author), not a
--   second dismiss.
-- * warn and suspend add a moderation.sanctions row on the subject's account,
--   linked to the case, and emit sanction.created. A suspension needs a
--   future end; it moves an active account to `suspended`
--   (identity.advance), and moderation.end_suspensions (every five minutes)
--   reinstates it once no suspension is current (suspension.ended). admit now checks sanctions
--   before the access state, so a suspended member hears `suspended` and
--   when it ends. Nobody sanctions themselves.
-- * Every action is one row in moderation.actions, now with its case. The log
--   is append-only: no grant to update or delete, and a trigger refuses both
--   (the one exception: the actor's account is purged, on delete set null).
--   log_action keeps its signature for claims.
-- * Reads: api.list_queue(scope_kind, scope_id, cursor), open cases oldest
--   first with their wait; api.get_case(case), the evidence, the reports and
--   the subject's past actions. Only those with authority for the scope read
--   them. Reporters are named to global moderators only, and never to the
--   member the case is about (Decision K69 default).
-- * The note is the moderator's record and is not word-filtered. The member's
--   notice of a sanction (a notification type) is a follow-up.

-- admit: a kind for moderators' actions (no limit rows), and sanctions are
-- checked before the access state (body as in 0049).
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
    'claim_decision', 'moderate'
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

-- The log ------------------------------------------------------------------------------

-- The evidence-retention purge (K95/K97) must handle this reference before it
-- deletes a case: the log is append-only and keeps its rows.
alter table moderation.actions
  add column case_id uuid references moderation.cases (case_id);
create index actions_case on moderation.actions (case_id) where case_id is not null;

create function moderation.actions_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- The account behind an action is purged: its id goes, the row stays.
  if tg_op = 'UPDATE' and old.actor_account_id is not null and new.actor_account_id is null
     and to_jsonb(new) - 'actor_account_id' = to_jsonb(old) - 'actor_account_id' then
    return new;
  end if;
  raise exception 'kv:append_only';
end
$$;

create trigger actions_append_only before update or delete on moderation.actions
  for each row execute function moderation.actions_append_only();
create trigger actions_no_truncate before truncate on moderation.actions
  for each statement execute function moderation.actions_append_only();

-- Authority ----------------------------------------------------------------------------

-- Global moderators, or the scope's own authority_fn (an organizer for 'group').
create function moderation.has_authority(account uuid, scope_kind text, scope_id uuid)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  fn regprocedure;
  yes boolean;
begin
  if moderation.global_authority(has_authority.account, null) then
    return true;
  end if;
  select s.authority_fn into fn from moderation.scopes s
  where s.kind = has_authority.scope_kind and s.kind <> 'global';
  if fn is null or has_authority.scope_id is null then
    return false;
  end if;
  execute format('select %s($1, $2)', fn::regproc) into yes
    using has_authority.account, has_authority.scope_id;
  return coalesce(yes, false);
end
$$;

-- Acting -------------------------------------------------------------------------------

-- Returns the action's id in the log.
create function moderation.act(
  account uuid, target jsonb, action text, note text, until timestamptz default null
)
returns bigint
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  why text := nullif(btrim(act.note), '');
  c moderation.cases;
  t moderation.subject_types;
  s_type text;
  s_id uuid;
  sc_kind text;
  sc_id uuid;
  owner uuid;
  glob boolean := moderation.global_authority(act.account, null);
  changed integer := 0;
  sanction uuid;
  logged bigint;
begin
  perform identity.require_participant(act.account);
  perform moderation.require(moderation.admit('moderate'));
  if act.action is null or act.action not in ('hide', 'restore', 'warn', 'suspend', 'dismiss')
     or why is null or length(why) > 1000 or jsonb_typeof(act.target) is distinct from 'object'
     or (act.until is not null) <> (act.action = 'suspend') or act.until <= now() then
    raise exception 'kv:invalid';
  end if;

  if act.target ? 'case_id' then
    select * into c from moderation.cases x
    where x.case_id = (act.target ->> 'case_id')::uuid for update;
    if c.case_id is null then
      raise exception 'kv:not_found';
    end if;
    s_type := c.subject_type;
    s_id := c.subject_id;
  else
    s_type := act.target ->> 'subject_type';
    s_id := (act.target ->> 'subject_id')::uuid;
    select * into c from moderation.cases x
    where x.subject_type = s_type and x.subject_id = s_id and x.state = 'open' for update;
  end if;
  select * into t from moderation.subject_types x where x.type = s_type;
  if t.type is null or s_id is null then
    raise exception 'kv:invalid';
  end if;
  if c.case_id is not null then
    sc_kind := c.scope_kind;
    sc_id := c.scope_id;
  else
    execute format('select * from %s($1)', t.scope_fn::regproc) into sc_kind, sc_id using s_id;
    if sc_kind is null then
      raise exception 'kv:not_found';
    end if;
  end if;

  if act.action in ('warn', 'suspend') and not glob then
    raise exception 'kv:forbidden';
  elsif not moderation.has_authority(act.account, sc_kind, sc_id) then
    raise exception 'kv:forbidden';
  end if;
  execute format('select %s($1)', t.owner_fn::regproc) into owner using s_id;
  if owner = act.account then
    raise exception 'kv:forbidden';
  end if;
  -- Only global authority undoes a global moderator's hide.
  if act.action = 'restore' and not glob and (
    select a.scope_kind from moderation.actions a
    where a.subject_type = s_type and a.subject_id = s_id and a.action = 'hide'
    order by a.action_id desc limit 1) = 'global' then
    raise exception 'kv:forbidden';
  end if;
  -- The log records the authority used.
  if glob then
    sc_kind := 'global';
    sc_id := null;
  end if;
  if act.action = 'dismiss' and c.case_id is null then
    raise exception 'kv:invalid';
  elsif act.action = 'dismiss' and c.state <> 'open' then
    raise exception 'kv:already_decided';
  end if;

  if act.action = 'hide' then
    insert into moderation.hidden_subjects (subject_type, subject_id) values (s_type, s_id)
    on conflict do nothing;
    get diagnostics changed = row_count;
    execute format('select %s($1, true)', t.set_hidden_fn::regproc) using s_id;
  elsif act.action = 'restore' then
    delete from moderation.hidden_subjects h where h.subject_type = s_type and h.subject_id = s_id;
    get diagnostics changed = row_count;
    execute format('select %s($1, false)', t.set_hidden_fn::regproc) using s_id;
  elsif act.action in ('warn', 'suspend') then
    if owner is null then
      raise exception 'kv:invalid';
    elsif identity.has_role(owner, 'admin') then
      raise exception 'kv:forbidden';
    end if;
    insert into moderation.sanctions (account_id, kind, until, case_id)
    values (owner, case when act.action = 'warn' then 'warning' else 'suspension' end,
            act.until, c.case_id)
    returning sanction_id into sanction;
    if act.action = 'suspend'
       and (select a.access_state from identity.accounts a where a.account_id = owner) = 'active' then
      perform identity.advance(owner, 'suspend');
    end if;
  end if;

  insert into moderation.actions
    (actor_account_id, scope_kind, scope_id, action, subject_type, subject_id, note, case_id)
  values (act.account, sc_kind, sc_id, act.action, s_type, s_id, why, c.case_id)
  returning action_id into logged;

  if c.case_id is not null and c.state = 'open' then
    update moderation.cases x
    set state = case when act.action = 'dismiss' then 'dismissed' else 'resolved' end,
        closed_at = now()
    where x.case_id = c.case_id;
    perform kernel.emit('case.closed', jsonb_build_object(
      'case_id', c.case_id, 'action_id', logged, 'scope_kind', c.scope_kind,
      'scope_id', c.scope_id));
  end if;
  if changed > 0 then
    perform kernel.emit(
      case when act.action = 'hide' then 'content.hidden' else 'content.restored' end,
      jsonb_build_object(
        'subject_type', s_type, 'subject_id', s_id, 'case_id', c.case_id, 'action_id', logged,
        'reason', 'action',
        'recipients', case when owner is null then '[]'::jsonb
          else jsonb_build_array(jsonb_build_object('account', owner, 'role', 'author')) end));
  end if;
  if sanction is not null then
    perform kernel.emit('sanction.created', jsonb_build_object(
      'sanction_id', sanction, 'account_id', owner, 'case_id', c.case_id, 'action_id', logged,
      'kind', case when act.action = 'warn' then 'warning' else 'suspension' end,
      'recipients', jsonb_build_array(jsonb_build_object('account', owner, 'role', 'sanctioned'))));
  end if;
  return logged;
exception
  when invalid_text_representation then
    raise exception 'kv:invalid';
end
$$;

-- Every five minutes: reinstate suspended accounts whose suspensions have all
-- ended. Only a sanction's suspension is undone: the account's latest
-- suspension must have ended after it entered `suspended`, so an account
-- suspended otherwise (or after its sanctions ended) is left alone.
create function moderation.end_suspensions()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  run_id bigint := kernel.start_job('moderation_end_suspensions');
  ended uuid;
  done integer := 0;
begin
  for ended in
    select a.account_id from identity.accounts a
    where a.access_state = 'suspended'
      and (select max(s.until) from moderation.sanctions s
           where s.account_id = a.account_id and s.kind = 'suspension')
          between a.state_changed_at and now()
  loop
    perform identity.advance(ended, 'reinstate');
    perform kernel.emit('suspension.ended', jsonb_build_object('account_id', ended));
    done := done + 1;
  end loop;
  perform kernel.finish_job(run_id, 'ok', jsonb_build_object('reinstated', done));
  return done;
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-moderation-end-suspensions', '*/5 * * * *',
                          'select moderation.end_suspensions()');
  end if;
end
$$;

-- Reading the queue --------------------------------------------------------------------

-- Open cases in one scope, oldest first, 30 to a page. `cursor` is the
-- next_cursor of the last row already shown.
create function moderation.list_queue(
  account uuid, scope_kind text, scope_id uuid, cursor text default null
)
returns table (
  case_id uuid, subject_type text, subject_id uuid, opened_at timestamptz,
  wait_seconds integer, report_count integer, reasons text[], next_cursor text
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
  perform identity.require_participant(list_queue.account);
  if not exists (select from moderation.scopes s where s.kind = list_queue.scope_kind)
     or (list_queue.scope_kind = 'global') <> (list_queue.scope_id is null) then
    raise exception 'kv:invalid';
  end if;
  if not moderation.has_authority(list_queue.account, list_queue.scope_kind, list_queue.scope_id) then
    raise exception 'kv:forbidden';
  end if;
  if list_queue.cursor is not null then
    select x.name_key::timestamptz, x.id into after_at, after_id
    from actors.decode_cursor(list_queue.cursor) x;
  end if;

  ids := array(
    select c.case_id from moderation.cases c
    where c.state = 'open' and c.scope_kind = list_queue.scope_kind
      and c.scope_id is not distinct from list_queue.scope_id
      and (after_id is null or (c.opened_at, c.case_id) > (after_at, after_id))
    order by c.opened_at, c.case_id
    limit page_size + 1);
  more := cardinality(ids) > page_size;
  ids := ids[1:page_size];

  return query
  select c.case_id, c.subject_type, c.subject_id, c.opened_at,
         extract(epoch from now() - c.opened_at)::integer,
         (select count(*)::integer from moderation.reports r where r.case_id = c.case_id),
         array(select distinct r.reason from moderation.reports r
               where r.case_id = c.case_id order by r.reason),
         case when more and u.ord = page_size
           then actors.encode_cursor(c.opened_at::text, c.case_id) end
  from unnest(ids) with ordinality u (case_id, ord)
  join moderation.cases c on c.case_id = u.case_id
  order by u.ord;
exception
  when invalid_datetime_format or datetime_field_overflow then
    raise exception 'kv:invalid';
end
$$;

-- One case: the evidence, the reports, and every action on its subject.
create function moderation.get_case(account uuid, "case" uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  c moderation.cases;
  owner uuid;
  named boolean;
begin
  perform identity.require_participant(get_case.account);
  select * into c from moderation.cases x where x.case_id = get_case."case";
  if c.case_id is null then
    raise exception 'kv:not_found';
  end if;
  if not moderation.has_authority(get_case.account, c.scope_kind, c.scope_id) then
    raise exception 'kv:forbidden';
  end if;
  execute format('select %s($1)', (select t.owner_fn::regproc from moderation.subject_types t
                                   where t.type = c.subject_type))
    into owner using c.subject_id;
  if owner = get_case.account then
    raise exception 'kv:forbidden';
  end if;
  named := moderation.global_authority(get_case.account, null);

  return jsonb_build_object(
    'case_id', c.case_id, 'subject_type', c.subject_type, 'subject_id', c.subject_id,
    'scope_kind', c.scope_kind, 'scope_id', c.scope_id, 'state', c.state,
    'opened_at', c.opened_at, 'closed_at', c.closed_at,
    'evidence', coalesce((
      select jsonb_agg(jsonb_build_object('snapshot', e.snapshot, 'taken_at', e.taken_at)
                       order by e.taken_at, e.evidence_id)
      from moderation.evidence e where e.case_id = c.case_id), '[]'),
    'reports', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'reason', r.reason, 'note', r.note, 'created_at', r.created_at,
               'reporter_actor_id', case when named then actors.actor_of(r.reporter_account_id) end))
             order by r.created_at, r.report_id)
      from moderation.reports r where r.case_id = c.case_id), '[]'),
    'actions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'action_id', a.action_id, 'action', a.action, 'note', a.note,
               'case_id', a.case_id, 'scope_kind', a.scope_kind, 'created_at', a.created_at,
               'by_actor_id', actors.actor_of(a.actor_account_id))
             order by a.created_at, a.action_id)
      from moderation.actions a
      where a.subject_type = c.subject_type and a.subject_id = c.subject_id), '[]'));
end
$$;

revoke execute on function
  moderation.actions_append_only(), moderation.has_authority(uuid, text, uuid),
  moderation.act(uuid, jsonb, text, text, timestamptz), moderation.end_suspensions(),
  moderation.list_queue(uuid, text, uuid, text), moderation.get_case(uuid, uuid)
from public, anon, authenticated;
grant execute on function moderation.end_suspensions() to service_role;

-- api ----------------------------------------------------------------------------------

insert into kernel.write_rpcs (object) values
  ('moderation.act(uuid,jsonb,text,text,timestamptz)'),
  ('api.act(jsonb,text,text,timestamptz)')
on conflict do nothing;

create function api.act(
  case_or_subject jsonb, action text, note text, until timestamptz default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return moderation.act(auth.uid(), act.case_or_subject, act.action, act.note, act.until);
end
$$;

create function api.list_queue(scope_kind text, scope_id uuid default null, cursor text default null)
returns table (
  case_id uuid, subject_type text, subject_id uuid, opened_at timestamptz,
  wait_seconds integer, report_count integer, reasons text[], next_cursor text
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
  return query select * from moderation.list_queue(
    auth.uid(), list_queue.scope_kind, list_queue.scope_id, list_queue.cursor);
end
$$;

create function api.get_case("case" uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return moderation.get_case(auth.uid(), get_case."case");
end
$$;

revoke execute on function
  api.act(jsonb, text, text, timestamptz), api.list_queue(text, uuid, text), api.get_case(uuid)
from public, anon;
grant execute on function
  api.act(jsonb, text, text, timestamptz), api.list_queue(text, uuid, text), api.get_case(uuid)
to authenticated, service_role;

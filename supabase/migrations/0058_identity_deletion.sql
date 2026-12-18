-- 0058 account deletion request and cancel (K96, US-61; tech spec 3.12).
--
-- api.request_deletion moves the caller to deletion_pending through
-- identity.advance, which sets purge_at to identity.deletion_grace_days (14)
-- from now and emits account.deletion_requested (ids only). The member actor
-- turns inactive (the 0010 trigger), so every read hides their profile,
-- posts, comments, messages and events at once; nothing is deleted. The
-- request also ends every session the database can reach (auth.sessions and
-- auth.refresh_tokens), and the dispatcher routes the event to
-- notifications.forget_devices (api.drop_push_tokens, 0040), so identity
-- never calls the higher notifications module (invariant 1).
--
-- api.cancel_deletion returns the account to the state it came from and
-- clears purge_at (identity.advance, account.deletion_cancelled). Rows were
-- never touched, so the profile, posts, follows, memberships and preferences
-- come back with the actor. Sessions on other phones and push tokens do not.
--
-- An applicant already turned down (pending_approval with purge_at set,
-- 0007) cannot ask: a request and a cancel would clear their purge. A
-- suspension given while the deletion is pending is kept for the cancel
-- (identity.suspend, called by moderation.act).
--
-- api.get_gate also reports purge_at while a deletion is pending, so the app
-- can show the one cancel-or-sign-out screen with the date.
--
-- The purge itself is K97 and K98.

-- Sessions ------------------------------------------------------------------------

-- Ends every session of the account: refresh tokens can no longer be
-- exchanged, so each phone is signed out when its access token expires.
-- auth.sessions and auth.refresh_tokens belong to Supabase Auth, so they are
-- reached only when they exist (a bare Postgres has neither). If the
-- database may not touch them, the request still goes through with a
-- warning; the app also signs out of every session (signOut scope global).
-- Returns how many sessions were ended.
create function identity.end_sessions(account uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  ended integer := 0;
begin
  begin
    if to_regclass('auth.refresh_tokens') is not null then
      execute 'delete from auth.refresh_tokens where user_id = $1::text'
        using end_sessions.account;
    end if;
    if to_regclass('auth.sessions') is not null then
      execute 'delete from auth.sessions where user_id = $1' using end_sessions.account;
      get diagnostics ended = row_count;
    end if;
  exception when insufficient_privilege then
    raise warning 'kv: sessions not ended for a deletion request (no privilege on auth)';
  end;
  return ended;
end
$$;

-- Request and cancel ----------------------------------------------------------------

-- When the account entered the state a cancel returns to. A cancel back to
-- suspended gives it back as state_changed_at (moderation.end_suspensions
-- reads it: a suspension that ended during the grace period still ends after
-- a cancel).
alter table identity.accounts add column resume_changed_at timestamptz;

-- Moves the account to deletion_pending and returns the purge time. Allowed
-- from every pending state, active and suspended (identity.advance refuses
-- deletion_pending and age_ineligible with kv:invalid_transition), but not
-- for an applicant already turned down, whose purge is due (0007).
create function identity.request_deletion(account uuid)
returns timestamptz
language plpgsql
set search_path = ''
as $$
declare
  changed_at timestamptz;
  turned_down boolean;
  purge timestamptz;
begin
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

-- Returns the account to the state it was in before the request and clears
-- purge_at. Returns that state. Only a return to suspended gets its old
-- state_changed_at back; a pending step starts its clock again from the
-- cancel (identity.cleanup_pending reads it for pending_invite, and the
-- grace period must not count against it).
create function identity.cancel_deletion(account uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  back_to text := identity.advance(cancel_deletion.account, 'cancel_deletion');
begin
  update identity.accounts a
  set state_changed_at = case when back_to = 'suspended'
                              then coalesce(a.resume_changed_at, a.state_changed_at)
                              else a.state_changed_at end,
      resume_changed_at = null
  where a.account_id = cancel_deletion.account;
  return back_to;
end
$$;

-- Suspends the account for a sanction. An active account turns suspended
-- (identity.advance). An account whose deletion is pending and that came
-- from active stays deletion_pending, but a cancel now returns it to
-- suspended, its clock starting now. Any other state is left as it is.
create function identity.suspend(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  current_state text;
  came_from text;
begin
  select a.access_state, a.resume_state into current_state, came_from
  from identity.accounts a where a.account_id = suspend.account for update;
  if current_state = 'active' then
    perform identity.advance(suspend.account, 'suspend');
  elsif current_state = 'deletion_pending' and came_from = 'active' then
    perform set_config('identity.advancing', 'on', true);
    update identity.accounts a set resume_state = 'suspended', resume_changed_at = now()
    where a.account_id = suspend.account;
    perform set_config('identity.advancing', '', true);
  end if;
end
$$;

revoke execute on function
  identity.end_sessions(uuid), identity.request_deletion(uuid), identity.cancel_deletion(uuid),
  identity.suspend(uuid)
from public, anon, authenticated;
grant execute on function
  identity.end_sessions(uuid), identity.request_deletion(uuid), identity.cancel_deletion(uuid),
  identity.suspend(uuid)
to service_role;

-- api -------------------------------------------------------------------------------

create function api.request_deletion()
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  return identity.request_deletion(caller);
end
$$;

create function api.cancel_deletion()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  return identity.cancel_deletion(caller);
end
$$;

revoke execute on function api.request_deletion(), api.cancel_deletion() from public, anon;
grant execute on function api.request_deletion(), api.cancel_deletion() to authenticated;

-- Both change state, so the structural check holds them to the write-RPC
-- rules; their reviewed exemptions are in supabase/invariant_exemptions.sql.
insert into kernel.write_rpcs (object) values
  ('api.request_deletion()'),
  ('api.cancel_deletion()');

-- The gate reports the purge time ----------------------------------------------------

-- get_gate gains a column, so it is dropped and made again with the same rules.
drop function api.get_gate();

-- Where the caller stands at the gate: their access state, the rules version
-- they still have to accept (null when nothing is due), the UI language saved
-- to the account (null until one is saved), and, while a deletion is
-- pending, when the account will be purged (null otherwise).
create function api.get_gate()
returns table (state text, rules_version_due integer, ui_language text, purge_at timestamptz)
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
  return query
    select a.access_state,
           case when identity.rules_accepted(caller) then null
                else identity.current_rules_version() end,
           a.ui_language,
           case when a.access_state = 'deletion_pending' then a.purge_at end
    from identity.accounts a
    where a.account_id = caller;
  if not found then
    raise exception 'kv:not_found';
  end if;
end
$$;

revoke execute on function api.get_gate() from public, anon;
grant execute on function api.get_gate() to authenticated, service_role;

-- The inbox skips notices from an actor who is no longer active -----------------------

-- Same as 0049, plus: a notice whose actor is inactive (a member whose
-- deletion is pending, or suspended) is left out, so the inbox shows nothing
-- of theirs either. Claim notices keep their own rule. Nothing is deleted, so
-- a cancelled deletion brings the notices back.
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
         or (not coalesce(graph.hidden_between(me, n.actor_id), false)
             and exists (select from actors.actors a
                         where a.actor_id = n.actor_id and a.status = 'active')))
    and (list_notifications.cursor_at is null
         or (n.created_at, n.notification_id)
            < (list_notifications.cursor_at, list_notifications.cursor_id))
  order by n.created_at desc, n.notification_id desc
  limit 20;
end
$$;

-- A suspension reaches a pending deletion --------------------------------------------

-- Body as in 0057 apart from the line marked K96: a suspension goes through
-- identity.suspend, so a member whose deletion is pending comes back
-- suspended if they cancel.
create or replace function moderation.act(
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
  if act.action is null
     or act.action not in ('hide', 'restore', 'warn', 'suspend', 'dismiss', 'reopen')  -- K89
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

  if act.action in ('warn', 'suspend', 'reopen') and not glob then  -- K89: reopen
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
  -- K89: a reopen names a closed case, and waits while a newer case on the
  -- subject is open (one open case per subject).
  elsif act.action = 'reopen' and (
    not (act.target ? 'case_id') or c.state = 'open'
    or exists (select from moderation.cases x
               where x.subject_type = s_type and x.subject_id = s_id and x.state = 'open')) then
    raise exception 'kv:invalid';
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
    if act.action = 'suspend' then
      perform identity.suspend(owner);  -- K96
    end if;
  end if;

  insert into moderation.actions
    (actor_account_id, scope_kind, scope_id, action, subject_type, subject_id, note, case_id)
  values (act.account, sc_kind, sc_id, act.action, s_type, s_id, why, c.case_id)
  returning action_id into logged;

  -- K89: the case goes back to its queues; the subject stays as it is.
  if act.action = 'reopen' then
    update moderation.cases x set state = 'open', closed_at = null where x.case_id = c.case_id;
    perform kernel.emit('case.reopened', jsonb_build_object(
      'case_id', c.case_id, 'action_id', logged, 'scope_kind', c.scope_kind,
      'scope_id', c.scope_id));
  end if;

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

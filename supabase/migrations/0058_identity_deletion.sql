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

-- When the account entered the state a cancel returns to, so a cancel gives
-- back state_changed_at too (moderation.end_suspensions reads it: a
-- suspension that ended during the grace period still ends after a cancel).
alter table identity.accounts add column resume_changed_at timestamptz;

-- Moves the account to deletion_pending and returns the purge time. Allowed
-- from every pending state, active and suspended (identity.advance refuses
-- deletion_pending and age_ineligible with kv:invalid_transition).
create function identity.request_deletion(account uuid)
returns timestamptz
language plpgsql
set search_path = ''
as $$
declare
  changed_at timestamptz;
  purge timestamptz;
begin
  select a.state_changed_at into changed_at
  from identity.accounts a where a.account_id = request_deletion.account;
  perform identity.advance(request_deletion.account, 'request_deletion');
  update identity.accounts a set resume_changed_at = changed_at
  where a.account_id = request_deletion.account
  returning a.purge_at into purge;
  perform identity.end_sessions(request_deletion.account);
  return purge;
end
$$;

-- Returns the account to the state it was in before the request and clears
-- purge_at. Returns that state.
create function identity.cancel_deletion(account uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  back_to text := identity.advance(cancel_deletion.account, 'cancel_deletion');
begin
  update identity.accounts a
  set state_changed_at = coalesce(a.resume_changed_at, a.state_changed_at),
      resume_changed_at = null
  where a.account_id = cancel_deletion.account;
  return back_to;
end
$$;

revoke execute on function
  identity.end_sessions(uuid), identity.request_deletion(uuid), identity.cancel_deletion(uuid)
from public, anon, authenticated;
grant execute on function
  identity.end_sessions(uuid), identity.request_deletion(uuid), identity.cancel_deletion(uuid)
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

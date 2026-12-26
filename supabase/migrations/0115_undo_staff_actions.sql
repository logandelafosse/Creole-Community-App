-- 0115 an admin can take back a suspension or a page approval.
--
-- A suspension given for too long, or a page given to the wrong person, could be changed
-- only with SQL. The action log now says which of its rows can still be taken back, and
-- api.undo_action does it, with a note, as an action of its own in the log:
--
-- * end_suspension: every current suspension of the member ends now and they can take part
--   again. The sanctions stay on record, so their posts are still checked first for
--   moderation.low_tier_days after the suspension was given.
-- * remove_manager: the page has no manager and can be claimed again, as when a manager's
--   account is erased (0059). Imports update it again.

-- What can be taken back ---------------------------------------------------------------------

-- The way to take an action back while it still holds, on the newest such action only; null
-- when there is nothing to take back.
create function moderation.undo_of(a moderation.actions)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when a.action = 'suspend'
      and exists (
        select from moderation.sanctions s
        where s.account_id = a.subject_account_id and s.kind = 'suspension'
          and s.starts_at <= now() and s.until > now())
      and not exists (
        select from moderation.actions x
        where x.subject_account_id = a.subject_account_id and x.action = 'suspend'
          and x.action_id > a.action_id)
      then 'end_suspension'
    when a.action = 'approve_claim'
      and exists (select from actors.page_roles r where r.page_actor_id = a.subject_id)
      and not exists (
        select from moderation.actions x
        where x.subject_type = a.subject_type and x.subject_id = a.subject_id
          and x.action = 'approve_claim' and x.action_id > a.action_id)
      then 'remove_manager'
  end
$$;

-- Taking it back -------------------------------------------------------------------------------

-- Returns false when it no longer holds: it ended, or someone took it back first.
create function moderation.undo_action(account uuid, action_id bigint, note text)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  why text := nullif(btrim(undo_action.note), '');
  a moderation.actions;
  undo text;
  about uuid;
  logged bigint;
begin
  perform identity.require_participant(undo_action.account);
  perform moderation.require(moderation.admit('moderate'));
  if not identity.has_role(undo_action.account, 'admin') then
    raise exception 'kv:forbidden';
  end if;
  if why is null or length(why) > 1000 then
    raise exception 'kv:invalid';
  end if;
  select x.* into a from moderation.actions x where x.action_id = undo_action.action_id;
  if not found then
    raise exception 'kv:not_found';
  end if;

  -- One at a time: moderation.act locks the account when it suspends, and
  -- actors.decide_claim the page when it approves.
  if a.action = 'suspend' then
    perform from identity.accounts x where x.account_id = a.subject_account_id for update;
  elsif a.action = 'approve_claim' then
    perform from actors.pages p where p.actor_id = a.subject_id for update;
  end if;
  undo := moderation.undo_of(a);
  if undo is null then
    return false;
  end if;

  about := case undo when 'end_suspension' then actors.actor_of(a.subject_account_id)
                     else a.subject_id end;
  logged := moderation.log_action(undo_action.account, 'global', null, undo, 'profile', about, why);

  if undo = 'end_suspension' then
    -- `until` stays after starts_at (a check on the table).
    update moderation.sanctions s
    set until = greatest(now(), s.starts_at + interval '1 microsecond')
    where s.account_id = a.subject_account_id and s.kind = 'suspension' and s.until > now();
    -- An account that asked for deletion meanwhile stays as it is; if the member cancels,
    -- moderation.end_suspensions lets them back in.
    if (select x.access_state from identity.accounts x
        where x.account_id = a.subject_account_id) = 'suspended' then
      perform identity.advance(a.subject_account_id, 'reinstate');
    end if;
    perform kernel.emit('suspension.ended', jsonb_build_object(
      'account_id', a.subject_account_id, 'action_id', logged));
  else
    delete from actors.page_roles r where r.page_actor_id = a.subject_id;
    update actors.pages p set claimed = false, updated_at = now() where p.actor_id = a.subject_id;
    -- The claim is no longer approved, so its member can make a new one.
    update actors.claims c
    set state = 'rejected', note = null, decided_by = undo_action.account, decided_at = now()
    where c.page_actor_id = a.subject_id and c.state = 'approved';
    perform kernel.emit('page.unclaimed', jsonb_build_object(
      'page_id', a.subject_id, 'action_id', logged));
  end if;
  return true;
end
$$;

create function api.undo_action(action_id bigint, note text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return moderation.undo_action(auth.uid(), undo_action.action_id, undo_action.note);
end
$$;

insert into kernel.write_rpcs (object) values
  ('api.undo_action(bigint,text)'),
  ('moderation.undo_action(uuid,bigint,text)')
on conflict do nothing;

-- The log says so ------------------------------------------------------------------------------

drop function api.list_actions(jsonb, text);
drop function moderation.list_actions(uuid, jsonb, text);

-- As in 0055, plus undo, when a suspension that can be ended would end, and a page's name
-- (a page has no account to be named by).
create function moderation.list_actions(account uuid, filter jsonb, cursor text default null)
returns table (
  action_id bigint, action text, scope_kind text, scope_id uuid, subject_type text,
  subject_id uuid, subject_account_id uuid, subject_name text, by_account_id uuid,
  by_name text, case_id uuid, note text, created_at timestamptz, next_cursor text,
  undo text, suspended_until timestamptz
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  page_size constant integer := 30;
  f jsonb := coalesce(list_actions.filter, '{}');
  f_kind text;
  f_scope uuid;
  f_by uuid;
  f_subject uuid;
  before bigint;
  ids bigint[];
  more boolean;
begin
  perform identity.require_participant(list_actions.account);
  if not identity.has_role(list_actions.account, 'admin') then
    raise exception 'kv:forbidden';
  end if;
  if jsonb_typeof(f) <> 'object' or exists (
       select from jsonb_object_keys(f) k
       where k <> all (array['scope_kind', 'scope_id', 'by_account', 'subject_account']))
     or (list_actions.cursor is not null and list_actions.cursor !~ '^[0-9]{1,18}$') then
    raise exception 'kv:invalid';
  end if;
  f_kind := f ->> 'scope_kind';
  f_scope := (f ->> 'scope_id')::uuid;
  f_by := (f ->> 'by_account')::uuid;
  f_subject := (f ->> 'subject_account')::uuid;
  before := list_actions.cursor::bigint;

  ids := array(
    select a.action_id from moderation.actions a
    where (f_kind is null or a.scope_kind = f_kind)
      and (f_scope is null or a.scope_id = f_scope)
      and (f_by is null or a.actor_account_id = f_by)
      and (f_subject is null or a.subject_account_id = f_subject)
      and (before is null or a.action_id < before)
    order by a.action_id desc
    limit page_size + 1);
  more := cardinality(ids) > page_size;
  ids := ids[1:page_size];

  return query
  select a.action_id, a.action, a.scope_kind, a.scope_id, a.subject_type, a.subject_id,
         a.subject_account_id,
         coalesce(
           (select m.display_name from actors.member_profiles m
            where m.actor_id = actors.actor_of(a.subject_account_id)),
           (select p.name from actors.pages p
            where a.subject_type = 'profile' and p.actor_id = a.subject_id)),
         a.actor_account_id,
         (select m.display_name from actors.member_profiles m
          where m.actor_id = actors.actor_of(a.actor_account_id)),
         a.case_id, a.note, a.created_at,
         case when more and u.ord = page_size then a.action_id::text end,
         x.undo,
         case when x.undo = 'end_suspension' then (
           select max(s.until) from moderation.sanctions s
           where s.account_id = a.subject_account_id and s.kind = 'suspension') end
  from unnest(ids) with ordinality u (action_id, ord)
  join moderation.actions a on a.action_id = u.action_id
  cross join lateral (select moderation.undo_of(a)) x (undo)
  order by u.ord;
exception
  when invalid_text_representation then
    raise exception 'kv:invalid';
end
$$;

create function api.list_actions(filter jsonb default '{}', cursor text default null)
returns table (
  action_id bigint, action text, scope_kind text, scope_id uuid, subject_type text,
  subject_id uuid, subject_account_id uuid, subject_name text, by_account_id uuid,
  by_name text, case_id uuid, note text, created_at timestamptz, next_cursor text,
  undo text, suspended_until timestamptz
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
  return query select * from moderation.list_actions(
    auth.uid(), list_actions.filter, list_actions.cursor);
end
$$;

revoke all on function moderation.undo_of(moderation.actions),
  moderation.undo_action(uuid, bigint, text), moderation.list_actions(uuid, jsonb, text),
  api.undo_action(bigint, text), api.list_actions(jsonb, text)
from public, anon, authenticated;
grant execute on function api.undo_action(bigint, text), api.list_actions(jsonb, text)
to authenticated;

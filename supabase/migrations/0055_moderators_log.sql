-- 0055 moderators and the action log (K91, spec 4.3 and 4.7, US-59).
--
-- * api.set_role(account, role, granted) names or removes an admin or a
--   moderator. Admins only. It passes moderation.admit('moderate') first,
--   changes identity.roles through identity.change_role, writes the change to
--   the moderation log (grant_<role> / revoke_<role>, global scope, subject:
--   the member's profile) and emits role.changed (ids and codes only).
--   Naming a role the account already has, or removing one it lacks, changes
--   nothing, logs nothing and returns false.
-- * The last admin keeps their admin role (kv:last_admin). Every change
--   locks the admin rows first, so two admins stepping down at once cannot
--   leave none, and a caller who just lost admin is refused.
-- * api.list_staff(search) lists admins and moderators with their roles; with
--   `search`, active members whose name matches (for naming a new one).
--   Admins only.
-- * api.list_actions(filter, cursor) reads the log, newest first, 30 to a
--   page, with each action's note, who took it and whom it was about.
--   Filters: scope_kind, scope_id, by_account (the moderator), and
--   subject_account. Admins only (default; global moderators see each
--   case's history in get_case).
-- * To filter by the account an action is about, moderation.actions keeps
--   subject_account_id, set on insert from the subject type's owner_fn and
--   filled in once here for the rows already logged.

-- The account each action is about ------------------------------------------------------

alter table moderation.actions
  add column subject_account_id uuid references identity.accounts (account_id) on delete set null;
create index actions_by_subject_account
  on moderation.actions (subject_account_id, action_id desc) where subject_account_id is not null;
create index actions_by_actor
  on moderation.actions (actor_account_id, action_id desc) where actor_account_id is not null;

-- The account that owns a subject, through its type's owner_fn; null if none.
create function moderation.subject_owner(subject_type text, subject_id uuid)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  fn regprocedure;
  owner uuid;
begin
  select t.owner_fn into fn from moderation.subject_types t where t.type = subject_owner.subject_type;
  if fn is null then
    return null;
  end if;
  execute format('select %s($1)', fn::regproc) into owner using subject_owner.subject_id;
  return owner;
end
$$;

create function moderation.actions_subject_account()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Always from the owner, never a value the insert supplied.
  new.subject_account_id := moderation.subject_owner(new.subject_type, new.subject_id);
  return new;
end
$$;

create trigger actions_subject_account before insert on moderation.actions
  for each row execute function moderation.actions_subject_account();

-- Append-only as in 0052; an account's purge now clears either id the row
-- holds for it (on delete set null), and nothing else.
create or replace function moderation.actions_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and to_jsonb(new) - 'actor_account_id' - 'subject_account_id'
         = to_jsonb(old) - 'actor_account_id' - 'subject_account_id'
     and (new.actor_account_id is null or new.actor_account_id = old.actor_account_id)
     and (new.subject_account_id is null or new.subject_account_id = old.subject_account_id)
     and ((old.actor_account_id is not null and new.actor_account_id is null)
          or (old.subject_account_id is not null and new.subject_account_id is null)) then
    return new;
  end if;
  raise exception 'kv:append_only';
end
$$;

-- The rows logged before this migration (claims and K87 actions).
alter table moderation.actions disable trigger actions_append_only;
update moderation.actions a
set subject_account_id = moderation.subject_owner(a.subject_type, a.subject_id)
where a.subject_account_id is null;
alter table moderation.actions enable trigger actions_append_only;

-- Roles -------------------------------------------------------------------------------------

-- Gives (granted) or takes away a community role; true when something
-- changed. `by` must still be an admin once the admin rows are locked, and
-- the last admin keeps their admin role. Callers pass admit first.
create function identity.change_role(by uuid, target uuid, role text, granted boolean)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  changed integer;
begin
  if change_role.role is null or change_role.role not in ('admin', 'moderator')
     or change_role.granted is null or change_role.target is null then
    raise exception 'kv:invalid';
  end if;
  -- The account purge (K97) must check kv:last_admin under this same lock
  -- before it deletes an admin, or a purge and a step-down could leave none.
  perform from identity.roles r where r.role = 'admin' order by r.account_id for update;
  if not identity.has_role(change_role.by, 'admin') then
    raise exception 'kv:forbidden';
  end if;
  if not exists (select from identity.accounts a where a.account_id = change_role.target) then
    raise exception 'kv:not_found';
  end if;

  if change_role.granted then
    if not exists (select from identity.accounts a
                   where a.account_id = change_role.target and a.access_state = 'active') then
      raise exception 'kv:invalid';
    end if;
    insert into identity.roles (account_id, role, granted_by)
    values (change_role.target, change_role.role, change_role.by)
    on conflict do nothing;
  else
    if change_role.role = 'admin'
       and identity.has_role(change_role.target, 'admin')
       and not exists (select from identity.roles r
                       where r.role = 'admin' and r.account_id <> change_role.target) then
      raise exception 'kv:last_admin';
    end if;
    delete from identity.roles r
    where r.account_id = change_role.target and r.role = change_role.role;
  end if;
  get diagnostics changed = row_count;
  return changed > 0;
end
$$;

revoke execute on function identity.change_role(uuid, uuid, text, boolean)
from public, anon, authenticated;

create function moderation.set_role(account uuid, target uuid, role text, granted boolean)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  subject uuid;
  logged bigint;
begin
  perform moderation.require(moderation.admit('moderate'));
  if not identity.change_role(set_role.account, set_role.target, set_role.role, set_role.granted) then
    return false;
  end if;
  subject := actors.actor_of(set_role.target);
  if subject is null then
    raise exception 'kv:not_found';
  end if;
  logged := moderation.log_action(set_role.account, 'global', null,
    case when set_role.granted then 'grant_' else 'revoke_' end || set_role.role,
    'profile', subject, null);
  perform kernel.emit('role.changed', jsonb_build_object(
    'account_id', set_role.target, 'role', set_role.role, 'granted', set_role.granted,
    'action_id', logged));
  return true;
end
$$;

-- Reading the log ----------------------------------------------------------------------------

-- Newest first, 30 to a page; `cursor` is the next_cursor of the last row shown.
create function moderation.list_actions(account uuid, filter jsonb, cursor text default null)
returns table (
  action_id bigint, action text, scope_kind text, scope_id uuid, subject_type text,
  subject_id uuid, subject_account_id uuid, subject_name text, by_account_id uuid,
  by_name text, case_id uuid, note text, created_at timestamptz, next_cursor text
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
         (select m.display_name from actors.member_profiles m
          where m.actor_id = actors.actor_of(a.subject_account_id)),
         a.actor_account_id,
         (select m.display_name from actors.member_profiles m
          where m.actor_id = actors.actor_of(a.actor_account_id)),
         a.case_id, a.note, a.created_at,
         case when more and u.ord = page_size then a.action_id::text end
  from unnest(ids) with ordinality u (action_id, ord)
  join moderation.actions a on a.action_id = u.action_id
  order by u.ord;
exception
  when invalid_text_representation then
    raise exception 'kv:invalid';
end
$$;

revoke execute on function
  moderation.subject_owner(text, uuid), moderation.actions_subject_account(),
  moderation.set_role(uuid, uuid, text, boolean), moderation.list_actions(uuid, jsonb, text)
from public, anon, authenticated;

-- api ------------------------------------------------------------------------------------------

create function api.set_role(account uuid, role text, granted boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return moderation.set_role(auth.uid(), set_role.account, set_role.role, set_role.granted);
end
$$;

create function api.list_actions(filter jsonb default '{}', cursor text default null)
returns table (
  action_id bigint, action text, scope_kind text, scope_id uuid, subject_type text,
  subject_id uuid, subject_account_id uuid, subject_name text, by_account_id uuid,
  by_name text, case_id uuid, note text, created_at timestamptz, next_cursor text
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

-- Admins and moderators with their roles, by name; with `search`, up to 20
-- active members whose name holds it (case and accents ignored).
create function api.list_staff(search text default null)
returns table (account_id uuid, actor_id uuid, name text, roles text[])
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  q text := kernel.normalize(list_staff.search);
begin
  perform identity.require_participant(identity.require_admin());
  if length(q) > 60 then
    raise exception 'kv:invalid';
  end if;
  if q is null then
    return query
    select r.account_id, a.actor_id, m.display_name, array_agg(r.role order by r.role)
    from identity.roles r
    left join actors.actors a on a.account_id = r.account_id
    left join actors.member_profiles m on m.actor_id = a.actor_id
    group by r.account_id, a.actor_id, m.display_name
    order by m.display_name nulls last, r.account_id;
  else
    return query
    select a.account_id, a.actor_id, m.display_name,
           array(select r.role from identity.roles r
                 where r.account_id = a.account_id order by r.role)
    from actors.actors a
    join actors.member_profiles m on m.actor_id = a.actor_id
    join identity.accounts x on x.account_id = a.account_id
    where a.kind = 'member' and a.status = 'active' and x.access_state = 'active'
      and strpos(kernel.normalize(m.display_name), q) > 0
    order by m.display_name, a.account_id
    limit 20;
  end if;
end
$$;

revoke execute on function
  api.set_role(uuid, text, boolean), api.list_actions(jsonb, text), api.list_staff(text)
from public, anon;
grant execute on function
  api.set_role(uuid, text, boolean), api.list_actions(jsonb, text), api.list_staff(text)
to authenticated;

-- 0114 who decides a case about a page's manager or an admin.
--
-- Nobody decides a case about themselves. That now covers a page they manage: the case is
-- not in their queue, they can't open it (or its photos), and they can't act on the page.
-- And an admin's profile can be hidden by another admin only, as it already was for a
-- warning and a suspension.

-- The subject is the account's own: they made it, or it is a page they manage. A page the
-- account manages counts whatever its status, so this reads page_roles, not can_act_as.
create function moderation.is_own_subject(account uuid, subject_type text, subject_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
      moderation.subject_owner(is_own_subject.subject_type, is_own_subject.subject_id)
        = is_own_subject.account, false)
    or (is_own_subject.subject_type = 'profile' and exists (
      select from actors.page_roles r
      where r.page_actor_id = is_own_subject.subject_id
        and r.account_id = is_own_subject.account))
$$;
revoke all on function moderation.is_own_subject(uuid, text, uuid) from public, anon, authenticated;

-- As in 0112, asking is_own_subject. api.get_case and the photos of a case ask this.
create or replace function moderation.may_open_case(account uuid, c moderation.cases)
returns boolean
language sql
stable
set search_path = ''
as $$
  select moderation.has_authority(may_open_case.account, c.scope_kind, c.scope_id)
    and not moderation.is_own_subject(may_open_case.account, c.subject_type, c.subject_id)
$$;

-- As in 0113, plus both rules.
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
  waits boolean;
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
  if moderation.is_own_subject(act.account, s_type, s_id) then
    raise exception 'kv:forbidden';
  end if;
  -- An admin's profile is hidden by another admin only.
  if act.action = 'hide' and s_type = 'profile' and identity.has_role(owner, 'admin')
     and not identity.has_role(act.account, 'admin') then
    raise exception 'kv:forbidden';
  end if;
  -- Only global authority undoes a global moderator's hide.
  if act.action = 'restore' and not glob and (
    select a.scope_kind from moderation.actions a
    where a.subject_type = s_type and a.subject_id = s_id and a.action = 'hide'
    order by a.action_id desc limit 1) = 'global' then
    raise exception 'kv:forbidden';
  end if;
  waits := moderation.is_waiting(s_type, s_id);
  -- The log records the authority used.
  if glob then
    sc_kind := 'global';
    sc_id := null;
  end if;
  if act.action = 'dismiss' and c.case_id is null then
    raise exception 'kv:invalid';
  elsif act.action = 'dismiss' and c.state <> 'open' then
    raise exception 'kv:already_decided';
  -- Held content leaves its queue published or hidden. A caller who read the case
  -- before its author's edit was held is told that it changed.
  elsif act.action = 'dismiss' and waits then
    raise exception 'kv:conflict';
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

  -- A warning or a suspension is about the author: held content still waits.
  if c.case_id is not null and c.state = 'open'
     and not (waits and act.action in ('warn', 'suspend')) then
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

-- As in 0071, asking is_own_subject.
create or replace function moderation.list_queue(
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
    where c.state = 'open'
      -- K89: the global queue holds every scope's cases.
      and (list_queue.scope_kind = 'global'
           or (c.scope_kind = list_queue.scope_kind and c.scope_id = list_queue.scope_id))
      and (after_id is null or (c.opened_at, c.case_id) > (after_at, after_id))
      -- #171: get_case and act refuse a subject the caller owns, so the queue omits it.
      and not moderation.is_own_subject(list_queue.account, c.subject_type, c.subject_id)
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

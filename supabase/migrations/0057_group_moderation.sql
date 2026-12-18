-- 0057 group-scoped moderation (K89, spec 4.7 and 4.8, US-28).
--
-- * The global queue lists every open case, a group's as well as the global
--   ones, so a report on group content waits in the group's queue and in the
--   global queue. Only global moderators read the global queue; a group's
--   queue is unchanged (its organizers, and global moderators).
-- * api.act takes a sixth action, `reopen`: a global moderator opens a closed
--   case again ({"case_id"} only, with a note). It changes nothing on the
--   subject (a hidden post stays hidden until someone restores it), puts the
--   case back in its queues at its own scope, is logged at global scope and
--   emits case.reopened (ids only). It waits while a newer case on the same
--   subject is open. Organizers cannot reopen.
-- * Unchanged from 0052 and checked again in pgTAP 094: an organizer hides,
--   restores and dismisses only what is scoped to their group and not their
--   own; their actions are logged at group scope, a global moderator's at
--   global scope; only global authority restores a global hide.
-- * Function bodies as in 0052 apart from the lines marked K89.

create index cases_open_by_age on moderation.cases (opened_at, case_id) where state = 'open';

-- Acting: K89 adds reopen.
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
    if act.action = 'suspend'
       and (select a.access_state from identity.accounts a where a.account_id = owner) = 'active' then
      perform identity.advance(owner, 'suspend');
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

-- Reading the queue: K89 lists every open case in the global queue.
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

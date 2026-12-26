-- 0113 held content leaves the queue published or hidden.
--
-- A held post or comment is seen by its author alone, and its case is how a moderator
-- finds it. Until now a dismissal, a warning or a suspension closed the case and left the
-- content held, in no queue. Now, while the content is held and not hidden:
--
-- * dismiss is refused (kv:conflict, as for a text that changed);
-- * warn and suspend are logged on the case and leave it open;
-- * restore publishes it and hide hides it, and both close the case, as before.
--
-- api.get_case says whether its subject waits, so the app offers only what works. Content
-- that is already held with no open case goes back to its queue at the end of this file.

-- Which content is held --------------------------------------------------------------------

-- Null for a type that is never held.
alter table moderation.subject_types add column held_fn regprocedure;

create function content.post_held(subject_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select from content.posts p where p.post_id = post_held.subject_id and p.state = 'held')
$$;

create function content.comment_held(subject_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select from content.comments c
    where c.comment_id = comment_held.subject_id and c.state = 'held')
$$;

update moderation.subject_types set held_fn = 'content.post_held(uuid)' where type = 'post';
update moderation.subject_types set held_fn = 'content.comment_held(uuid)' where type = 'comment';

-- Held, and no moderator has hidden it.
create function moderation.is_waiting(subject_type text, subject_id uuid)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  fn regprocedure;
  held boolean;
begin
  select t.held_fn into fn from moderation.subject_types t where t.type = is_waiting.subject_type;
  if fn is null or moderation.is_hidden(is_waiting.subject_type, is_waiting.subject_id) then
    return false;
  end if;
  execute format('select %s($1)', fn::regproc) into held using is_waiting.subject_id;
  return held;
end
$$;

revoke all on function content.post_held(uuid), content.comment_held(uuid),
  moderation.is_waiting(text, uuid) from public, anon, authenticated;

-- Deciding ----------------------------------------------------------------------------------

-- As in 0058, plus the rule above.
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

-- As in 0052, plus `waiting`: an open case whose subject is held and not hidden.
create or replace function api.get_case("case" uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  detail jsonb;
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  detail := moderation.get_case(auth.uid(), get_case."case");
  return detail || jsonb_build_object('waiting',
    detail ->> 'state' = 'open'
    and moderation.is_waiting(detail ->> 'subject_type', (detail ->> 'subject_id')::uuid));
end
$$;

-- Content already held with no open case ------------------------------------------------------

-- As at the end of 0092, which left out only what a moderator had hidden.
do $$
begin
  perform moderation.hold_case('post', p.post_id, content.post_snapshot(p.post_id))
  from content.posts p
  where moderation.is_waiting('post', p.post_id)
    and not exists (
      select from moderation.cases c
      where c.subject_type = 'post' and c.subject_id = p.post_id and c.state = 'open');
  perform moderation.hold_case('comment', x.comment_id, content.comment_snapshot(x.comment_id))
  from content.comments x
  where moderation.is_waiting('comment', x.comment_id)
    and not exists (
      select from moderation.cases c
      where c.subject_type = 'comment' and c.subject_id = x.comment_id and c.state = 'open');
end
$$;

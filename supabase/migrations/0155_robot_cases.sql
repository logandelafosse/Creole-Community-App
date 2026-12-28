-- 0155 robots' cases: what a robot reports, and what is decided about it, is seen only by robots.
--
-- The second half of 0154. A robot reports another robot's post and the robot that keeps
-- their group decides, so that we hear when reporting stops working. No moderator or admin
-- meets that case: not in a queue, by its id, in the action log, in the weekly report or in
-- the check on cases that wait.

-- Moderation ------------------------------------------------------------------------------------

-- The places where only robots are. Moderation doesn't know groups (ADR 0005), so the robots'
-- group puts itself on this list, and stays on it when the robots are deleted.
create table moderation.robot_scopes (
  scope_kind text not null references moderation.scopes (kind),
  scope_id uuid not null,
  primary key (scope_kind, scope_id)
);
alter table moderation.robot_scopes enable row level security;
revoke all on moderation.robot_scopes from public, anon, authenticated;
grant select on moderation.robot_scopes to service_role;

create function groups.mark_robot_scope()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into moderation.robot_scopes (scope_kind, scope_id) values ('group', new.group_id);
  return new;
end
$$;
create trigger mark_robot_scope after insert on groups.robot_groups
for each row execute function groups.mark_robot_scope();
revoke execute on function groups.mark_robot_scope() from public, anon, authenticated;
insert into moderation.robot_scopes (scope_kind, scope_id)
select 'group', r.group_id from groups.robot_groups r;

-- Something of a robot's, or in the robots' group.
create function moderation.about_robot(subject_type text, subject_id uuid, scope_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select from moderation.robot_scopes r where r.scope_id = about_robot.scope_id)
    or identity.is_robot(
      moderation.subject_owner(about_robot.subject_type, about_robot.subject_id))
$$;

-- Written when the case opens, because the case outlives what it is about: once the robots
-- and their posts are deleted, nothing else says whose it was.
alter table moderation.cases add column robot boolean not null default false;

create function moderation.mark_robot_case()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.robot := moderation.about_robot(new.subject_type, new.subject_id, new.scope_id);
  return new;
end
$$;
create trigger mark_robot_case before insert on moderation.cases
for each row execute function moderation.mark_robot_case();
revoke execute on function moderation.about_robot(text, uuid, uuid), moderation.mark_robot_case()
from public, anon, authenticated;
grant execute on function moderation.about_robot(text, uuid, uuid) to service_role;

create or replace function moderation.list_queue(account uuid, scope_kind text, scope_id uuid, cursor text default null)
returns table(case_id uuid, subject_type text, subject_id uuid, opened_at timestamptz, wait_seconds integer, report_count integer, reasons text[], next_cursor text)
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
      and (identity.is_robot(list_queue.account)
           or not c.robot)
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

create or replace function moderation.may_open_case(account uuid, c moderation.cases)
returns boolean
language sql
stable
set search_path = ''
as $$
  select moderation.has_authority(may_open_case.account, c.scope_kind, c.scope_id)
    and not moderation.is_own_subject(may_open_case.account, c.subject_type, c.subject_id)
    and (identity.is_robot(may_open_case.account)
         or not c.robot)
$$;

create or replace function moderation.list_actions(account uuid, filter jsonb, cursor text default null)
returns table(action_id bigint, action text, scope_kind text, scope_id uuid, subject_type text, subject_id uuid, subject_account_id uuid, subject_name text, by_account_id uuid, by_name text, case_id uuid, note text, created_at timestamptz, next_cursor text, undo text, suspended_until timestamptz)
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
      and not identity.is_robot(a.actor_account_id)
      and not identity.is_robot(a.subject_account_id)
      and not exists (select from moderation.cases k where k.case_id = a.case_id and k.robot)
      and not exists (select from moderation.robot_scopes r where r.scope_id = a.scope_id)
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

create or replace function moderation.report(account uuid, subject_type text, subject_id uuid, reason text, note text default null)
returns void
language plpgsql
 SECURITY DEFINER
set search_path = ''
as $$
#variable_conflict use_column
declare
  t moderation.subject_types;
  snap jsonb;
  owner uuid;
  scope record;
  the_case uuid;
  clean_note text := nullif(btrim(report.note), '');
  added integer;
begin
  -- Without the note: it may quote the words that were reported.
  perform moderation.require(moderation.admit('report'));
  perform identity.require_participant(report.account);

  select * into t from moderation.subject_types s where s.type = report.subject_type;
  if not found or report.subject_id is null
     or report.reason is null or length(coalesce(clean_note, '')) > 1000 then
    raise exception 'kv:invalid';
  end if;

  execute format('select %s($1)', t.snapshot_fn::regproc) into snap using report.subject_id;
  if snap is null then
    raise exception 'kv:not_found';
  end if;
  execute format('select %s($1)', t.owner_fn::regproc) into owner using report.subject_id;
  if owner = report.account then
    raise exception 'kv:invalid';
  end if;
  -- A robot reports only a robot, or the case would reach the moderators. Nor the reverse.
  if identity.is_robot(owner) <> identity.is_robot(report.account) then
    raise exception 'kv:not_found';
  end if;

  select c.case_id into the_case
  from moderation.cases c
  where c.subject_type = report.subject_type and c.subject_id = report.subject_id
    and c.state = 'open';

  if the_case is null then
    execute format('select * from %s($1)', t.scope_fn::regproc) into scope using report.subject_id;
    insert into moderation.cases (subject_type, subject_id, scope_kind, scope_id)
    values (report.subject_type, report.subject_id, scope.scope_kind, scope.scope_id)
    on conflict (subject_type, subject_id) where state = 'open' do nothing
    returning case_id into the_case;

    if the_case is null then
      -- Another report opened it at the same moment.
      select c.case_id into the_case
      from moderation.cases c
      where c.subject_type = report.subject_type and c.subject_id = report.subject_id
        and c.state = 'open';
    else
      insert into moderation.evidence (case_id, snapshot) values (the_case, snap);
      perform kernel.emit('case.opened', jsonb_build_object(
        'case_id', the_case,
        'subject_type', report.subject_type,
        'scope_kind', scope.scope_kind,
        'scope_id', scope.scope_id));
    end if;
  end if;

  -- One report per member per case; a second is quietly the same report.
  insert into moderation.reports (case_id, reporter_account_id, reason, note)
  values (the_case, report.account, report.reason, clean_note)
  on conflict (case_id, reporter_account_id) do nothing;
  get diagnostics added = row_count;

  if added > 0 then
    perform kernel.emit('report.created', jsonb_build_object(
      'case_id', the_case, 'subject_type', report.subject_type));
  end if;
end
$$;

create or replace function moderation.act(account uuid, target jsonb, action text, note text, until timestamptz DEFAULT NULL::timestamptz)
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

  if not identity.is_robot(act.account)
     and (c.robot or moderation.about_robot(s_type, s_id, sc_id)) then
    raise exception 'kv:not_found';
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

create or replace function content.get_revisions(account uuid, post uuid)
returns table(revision integer, text text, content_language text, created_at timestamptz)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  scope record;
  authority regprocedure;
  allowed boolean;
begin
  perform identity.require_participant(get_revisions.account);
  if get_revisions.account is distinct from auth.uid() then
    raise exception 'kv:forbidden';
  end if;

  select * into scope from content.post_scope(get_revisions.post);
  allowed := moderation.global_authority(get_revisions.account, null);
  if not allowed and scope.scope_kind is not null then
    select s.authority_fn into authority from moderation.scopes s where s.kind = scope.scope_kind;
    execute format('select %s($1, $2)', authority::regproc)
      into allowed using get_revisions.account, scope.scope_id;
  end if;
  if not coalesce(allowed, false) then
    raise exception 'kv:forbidden';
  end if;
  if scope.scope_kind is null
     or (not identity.is_robot(get_revisions.account)
         and moderation.about_robot('post', get_revisions.post, scope.scope_id)) then
    raise exception 'kv:not_found';
  end if;

  return query
  select r.revision, r.text, r.content_language, r.created_at
  from content.post_revisions r
  where r.post_id = get_revisions.post
  order by r.revision;
end
$$;

-- The check on waiting cases ------------------------------------------------------------------

create or replace function ops.run_check(e ops.expectations)
returns table(status text, level text, observed bigint, items bigint, detail text)
language plpgsql
stable
set search_path = ''
as $$
declare
  age interval;
  age2 interval;
  n bigint;
  n2 bigint;
  last_at timestamptz;
  last_done timestamptz;
  failures bigint;
  stuck bigint;
  warn_after interval := e.warn_after;
  fail_after interval := e.fail_after;
  p ops.part;
  ga ops.part;
begin
  if not e.watched then
    return query select 'skip', e.level, null::bigint, null::bigint, 'not_recorded';
    return;
  end if;

  if e.kind = 'outbox' then
    -- Claimable rows: how long each has waited since it could be claimed (its first
    -- attempt, or the end of its backoff). Rows in a retry backoff: age since emitted.
    select now() - min(greatest(d.created_at, d.next_attempt_at))
             filter (where d.next_attempt_at <= now()),
           count(*) filter (where d.next_attempt_at <= now()),
           now() - min(d.created_at) filter (where d.next_attempt_at > now()),
           count(*) filter (where d.next_attempt_at > now())
    into age, n, age2, n2
    from kernel.domain_events d
    where d.delivered_at is null and d.parked_at is null;
    p := ops.worst_part(array[
      (ops.grade(age, warn_after, fail_after), e.level,
       coalesce(extract(epoch from age), 0)::bigint, n, 'lag_seconds')::ops.part,
      (ops.grade(age2, warn_after, fail_after), 'ticket',
       coalesce(extract(epoch from age2), 0)::bigint, n2, 'retry_lag_seconds')::ops.part]);

  elsif e.kind = 'job' then
    select max(r.started_at), max(r.started_at) filter (where r.status <> 'running')
    into last_at, last_done
    from kernel.job_runs r where r.job = e.subject;
    -- Failed runs since the newest finished run that did not fail.
    select count(*) into failures
    from kernel.job_runs r
    where r.job = e.subject and r.status = 'failed'
      and r.started_at > coalesce((select max(o.started_at) from kernel.job_runs o
                                   where o.job = e.subject and o.status = 'ok'), '-infinity');
    -- Runs left running, with no finished run after them (a later run clears them).
    select count(*) into stuck
    from kernel.job_runs r
    where r.job = e.subject and r.status = 'running'
      and r.started_at > coalesce(last_done, '-infinity')
      and r.started_at < now() - make_interval(
        mins => kernel.config_int('ops.stuck_run_minutes', 10));
    if last_at is null and fail_after is null then
      ga := ('pass', e.level, null, 0, 'no_runs')::ops.part;
    elsif last_at is null then
      age := now() - e.created_at;
      ga := (case when age > fail_after then 'fail' else 'warn' end, e.level,
             extract(epoch from age)::bigint, 0, 'never_ran')::ops.part;
    else
      age := now() - last_at;
      ga := (ops.grade(age, warn_after, fail_after), e.level,
             extract(epoch from age)::bigint, 0, 'since_last_run')::ops.part;
    end if;
    p := ops.worst_part(array[
      ga,
      (case when failures = 0 then 'pass' when failures >= e.fail_count then 'fail'
            else 'warn' end, e.level, failures, failures, 'failed_runs')::ops.part,
      (case when stuck > 0 then 'fail' else 'pass' end, 'ticket', stuck, stuck,
       'stuck_run')::ops.part]);

  elsif e.kind = 'sync' then
    if warn_after is null or fail_after is null then
      age := make_interval(mins => greatest(1, kernel.config_int('sources.sync_interval_minutes', 30)));
      warn_after := coalesce(warn_after, 3 * age);
      fail_after := coalesce(fail_after, 6 * age);
    end if;
    -- A source fails when its last run failed and it has had no good run within
    -- fail_after, or (rss) its last good run is older than fail_after. A failed events
    -- feed, a failure after a recent good run, or an rss feed never synced or past
    -- warn_after warns.
    select coalesce(max(g.grade), 0), count(*) filter (where g.grade > 0)
    into failures, n
    from sources.sources s
    join sources.sync_state ss on ss.source_key = s.source_key
    cross join lateral (select case
      when ss.last_error is not null
           and (ss.last_ok_at is null or ss.last_ok_at < now() - fail_after) then 2
      when s.kind = 'rss' and ss.last_ok_at < now() - fail_after then 2
      when ss.last_error is not null or ss.events_error is not null then 1
      when s.kind = 'rss' and (ss.last_ok_at is null or ss.last_ok_at < now() - warn_after)
        then 1
      else 0 end) g (grade);
    p := (case failures when 2 then 'fail' when 1 then 'warn' else 'pass' end, e.level,
          n, n, 'failing_sources')::ops.part;

  elsif e.kind = 'purge' then
    -- The same accounts api.due_purges() hands the purge job (never the last admin).
    select now() - min(a.purge_at),
           count(*) filter (where a.purge_at < now() - warn_after)
    into age, n
    from identity.accounts a
    where a.access_state in ('deletion_pending', 'age_ineligible')
      and a.purge_at is not null and a.purge_at <= now()
      and not identity.is_last_admin(a.account_id);
    p := (ops.grade(age, warn_after, fail_after), e.level,
          coalesce(extract(epoch from age), 0)::bigint, n, 'overdue_seconds')::ops.part;

  elsif e.kind = 'queue' and e.subject = 'feedback.submissions' then
    -- Items admitted but not yet filed as an issue.
    select now() - min(s.created_at),
           count(*) filter (where s.created_at < now() - warn_after)
    into age, n
    from feedback.submissions s
    where s.state = 'pending';
    p := (ops.grade(age, warn_after, fail_after), e.level,
          coalesce(extract(epoch from age), 0)::bigint, n, 'oldest_pending_seconds')::ops.part;

  elsif e.kind = 'queue' and e.subject = 'feedback.erasures' then
    -- Deleted accounts' feedback issues not yet erased in the private repo.
    select now() - min(x.queued_at),
           count(*) filter (where x.queued_at < now() - warn_after)
    into age, n
    from feedback.erasures x
    where x.done_at is null;
    p := (ops.grade(age, warn_after, fail_after), e.level,
          coalesce(extract(epoch from age), 0)::bigint, n, 'oldest_unerased_seconds')::ops.part;

  elsif e.kind = 'queue' and e.subject = 'kernel.domain_events' then
    -- Events given up and not looked at since: any one fails, whatever its age.
    select count(*) into n
    from kernel.domain_events d
    where d.delivered_at is null and d.parked_at is not null
      and (d.acknowledged_at is null or d.acknowledged_at < d.parked_at);
    p := (case when n > 0 then 'fail' else 'pass' end, e.level, n, n, 'parked_events')::ops.part;

  elsif e.kind = 'queue' then
    select now() - min(c.opened_at),
           count(*) filter (where c.opened_at < now() - warn_after)
    into age, n
    from moderation.cases c
    where c.state = 'open'
      and not c.robot;
    p := (ops.grade(age, warn_after, fail_after), e.level,
          coalesce(extract(epoch from age), 0)::bigint, n, 'oldest_open_seconds')::ops.part;
  end if;

  return query select p.status, p.level, p.observed, p.items, p.detail;
end
$$;

-- The weekly report counts members ------------------------------------------------------------

create or replace function ops.weekly_report(week_of date default null)
returns table (measure text, week_start date, value bigint, total bigint)
language sql
stable
set search_path = ''
begin atomic
  with tz as (
    select identity.config_text('identity.day_time_zone', 'America/Chicago') as zone
  ),
  w as (
    select d as day0,
           (d::timestamp at time zone tz.zone) as t0,
           ((d + 7)::timestamp at time zone tz.zone) as t1
    from tz cross join lateral (
      select coalesce(weekly_report.week_of,
        (date_trunc('week', now() at time zone tz.zone))::date - 7) as d
    ) x
  )
  select 'active_members', w.day0,
    (select count(distinct ad.account_id) from identity.active_days ad
     where ad.day >= w.day0 and ad.day < w.day0 + 7
       and not identity.is_robot(ad.account_id)), null::bigint
  from w
  union all
  select 'new_members', w.day0,
    (select count(*) from identity.accounts ac
     where ac.created_at >= w.t0 and ac.created_at < w.t1
       and ac.access_state in ('active', 'suspended')
       and not identity.is_robot(ac.account_id)), null::bigint
  from w
  union all
  select 'member_posts', w.day0,
    (select count(*) from content.posts po
     where po.created_at >= w.t0 and po.created_at < w.t1
       and po.account_id is not null and po.subject_type is null and po.state <> 'deleted'
       and not identity.is_robot(po.account_id)
       and po.content_language = 'lou'),
    (select count(*) from content.posts po
     where po.created_at >= w.t0 and po.created_at < w.t1
       and po.account_id is not null and po.subject_type is null and po.state <> 'deleted'
       and not identity.is_robot(po.account_id))
  from w
  union all
  select 'cases_closed_within_24h', w.day0,
    (select count(*) from moderation.cases ca
     where ca.opened_at >= w.t0 and ca.opened_at < w.t1
       and not ca.robot
       and ca.closed_at is not null and ca.closed_at <= ca.opened_at + interval '24 hours'),
    (select count(*) from moderation.cases ca
     where ca.opened_at >= w.t0 and ca.opened_at < w.t1
       and not ca.robot)
  from w;
end;
-- An admin can't make a robot a moderator, which would put it in the list of staff.
create or replace function moderation.set_role(account uuid, target uuid, role text, granted boolean)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  subject uuid;
  logged bigint;
begin
  perform moderation.require(moderation.admit('moderate'));
  if identity.is_robot(set_role.target) and identity.has_role(set_role.account, 'admin') then
    raise exception 'kv:not_found';
  end if;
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


-- 0016 reports, cases and evidence (K41), and the `profile` subject type.
--
-- A member reports a subject (a type and an id) with a reason. All reports on
-- one subject join one open case. The first report snapshots the subject as
-- evidence, so the record survives an edit or a delete. Nothing here is
-- readable by members: the reporter is never shown to the reported member,
-- and the queue and case views come with moderation actions (K87).
--
-- Each reportable type registers four functions in moderation.subject_types:
--   snapshot_fn(subject_id uuid) returns jsonb            null when it's gone
--   set_hidden_fn(subject_id uuid, hidden boolean) returns void
--   scope_fn(subject_id uuid) returns table (scope_kind text, scope_id uuid)
--   owner_fn(subject_id uuid) returns uuid                the account behind it

-- Tables -------------------------------------------------------------------

create table moderation.cases (
  case_id uuid primary key default gen_random_uuid(),
  subject_type text not null references moderation.subject_types (type),
  subject_id uuid not null,
  scope_kind text not null references moderation.scopes (kind),
  scope_id uuid,
  state text not null default 'open' check (state in ('open', 'resolved', 'dismissed')),
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  check ((state = 'open') = (closed_at is null))
);
create unique index cases_one_open
  on moderation.cases (subject_type, subject_id) where state = 'open';
create index cases_queue on moderation.cases (scope_kind, scope_id, opened_at) where state = 'open';

create table moderation.reports (
  report_id uuid primary key default gen_random_uuid(),
  case_id uuid not null references moderation.cases (case_id) on delete cascade,
  -- A deleted account's reports go with it (spec 3.12).
  reporter_account_id uuid not null references identity.accounts (account_id) on delete cascade,
  reason text not null check (reason in (
    'spam', 'harassment', 'hate', 'sexual', 'violence', 'false_information',
    'impersonation', 'other')),
  note text check (length(note) <= 1000),
  created_at timestamptz not null default now(),
  unique (case_id, reporter_account_id)
);

-- The subject as it stood at the first report. No link to the subject, so it
-- outlives a delete.
create table moderation.evidence (
  evidence_id uuid primary key default gen_random_uuid(),
  case_id uuid not null references moderation.cases (case_id) on delete cascade,
  snapshot jsonb not null,
  taken_at timestamptz not null default now()
);
create index evidence_case on moderation.evidence (case_id);

alter table moderation.cases enable row level security;
alter table moderation.reports enable row level security;
alter table moderation.evidence enable row level security;
revoke all on moderation.cases, moderation.reports, moderation.evidence
  from public, anon, authenticated;
grant select, insert, update, delete on moderation.cases, moderation.reports, moderation.evidence
  to service_role;

-- The profile subject type ---------------------------------------------------
-- A profile is any actor: a member or a page. subject_id is the actor id.

create function actors.profile_snapshot(subject_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'actor_id', a.actor_id,
    'kind', a.kind,
    'status', a.status,
    'display_name', coalesce(m.display_name, p.name),
    'bio', coalesce(m.bio, p.description),
    'place', m.place,
    'avatar_media_id', m.avatar_media_id,
    'languages', to_jsonb(m.languages),
    'kv_level', m.kv_level)
  from actors.actors a
  left join actors.member_profiles m on m.actor_id = a.actor_id
  left join actors.pages p on p.actor_id = a.actor_id
  where a.actor_id = profile_snapshot.subject_id
$$;

-- Hiding a profile is recorded in moderation.hidden_subjects, which every
-- read of actors filters on; actors keeps no copy, so nothing to change here.
create function actors.profile_set_hidden(subject_id uuid, hidden boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  select null::void
$$;

create function actors.profile_scope(subject_id uuid)
returns table (scope_kind text, scope_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select 'global'::text, null::uuid
$$;

create function actors.profile_owner(subject_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select a.account_id from actors.actors a where a.actor_id = profile_owner.subject_id
$$;

revoke execute on function
  actors.profile_snapshot(uuid),
  actors.profile_set_hidden(uuid, boolean),
  actors.profile_scope(uuid),
  actors.profile_owner(uuid)
from public, anon, authenticated;

insert into moderation.subject_types (type, snapshot_fn, set_hidden_fn, scope_fn, owner_fn)
values ('profile',
        'actors.profile_snapshot(uuid)',
        'actors.profile_set_hidden(uuid,boolean)',
        'actors.profile_scope(uuid)',
        'actors.profile_owner(uuid)');

-- Reporting ------------------------------------------------------------------

create function moderation.report(
  account uuid, subject_type text, subject_id uuid, reason text, note text default null
)
returns void
language plpgsql
security definer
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
  perform moderation.require(moderation.admit('report', clean_note));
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

create function api.report(subject_type text, subject_id uuid, reason text, note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform moderation.report(auth.uid(), report.subject_type, report.subject_id,
                            report.reason, report.note);
end
$$;

insert into kernel.write_rpcs (object) values
  ('moderation.report(uuid,text,uuid,text,text)'),
  ('api.report(text,uuid,text,text)');

revoke execute on function moderation.report(uuid, text, uuid, text, text) from public, anon, authenticated;
revoke execute on function api.report(text, uuid, text, text) from public, anon;
grant execute on function api.report(text, uuid, text, text) to authenticated, service_role;

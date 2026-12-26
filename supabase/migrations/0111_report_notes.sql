-- 0111 a report's note is taken as written.
--
-- A member can quote what was said to them: the word filter no longer reads the
-- note, which only the people who decide the case see. The length limit, the
-- rate limit and the account checks stay.

-- As in 0016, admitted without the note.
create or replace function moderation.report(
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

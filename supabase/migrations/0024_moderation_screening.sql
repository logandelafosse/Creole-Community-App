-- 0024 asynchronous screening (K49).
--
-- After a post or comment is written, dispatch-events routes post.published,
-- post.edited and comment.created to the screen-content function. It asks
-- api.screening_subject for the text, sends it to the outside provider, and
-- stores the answer with api.record_screening (server only):
--
--   pass   the subject is marked passed; content held only because its
--          account is in the low trust tier (hold_reason 'held_for_review')
--          is released and its publish event goes out again, unless the
--          author is suspended now: then it stays held and a case opens.
--   flag   the subject is hidden through moderation.hidden_subjects and its
--          type's set_hidden_fn, and an open case gets it with evidence.
--   skip   the provider can't read it (no text, or it refuses the text): the
--          subject is marked skipped, never passed; held content gets a case.
--
-- Whenever an answer other than error leaves content held (a skip, a flag, a
-- pass that may not release, or one of these applied again after an edit or
-- a closed case), a case opens or the open one is joined.
--   error  the provider failed: the subject is marked error and nothing else
--          changes; the function reports a failure so the event is retried.
--
-- A result names the hash of the text it screened. One for text the subject
-- no longer has (edited or deleted since) is ignored as stale. For one text a
-- result only moves forward (error, skipped, passed, flagged), and a later
-- pass never undoes a flag; a moderator does. When the current text already
-- has its answer (a language-only edit, or an edit back to earlier text),
-- that answer is applied again, so held content is released as for a new
-- pass. Messages are never screened: only types in moderation.screening_types
-- are, and only posts and comments register.
--
-- A word-filter hold ('held_term') is for a moderator, never released here.
-- Provider language coverage: Kouri-Vini is not covered by any provider, and
-- French coverage is unverified. Screening is a second check after the word
-- filter and reports, not a guarantee.

insert into kernel.config (key, value) values ('moderation.screening_timeout_ms', '8000')
on conflict (key) do nothing;

-- Registry and results --------------------------------------------------------------

-- Subject types the provider screens. Each registers two functions:
--   text_fn(subject_id uuid) returns text
--       what to screen, locked against a concurrent edit: '' when the subject
--       has no text, null when it is gone
--   apply_fn(subject_id uuid, state text, release boolean) returns boolean
--       store the state; on 'passed' with release, free a low-trust-tier
--       hold. Returns true when the subject is still held for review.
create table moderation.screening_types (
  type text primary key references moderation.subject_types (type),
  text_fn regprocedure not null,
  apply_fn regprocedure not null,
  created_at timestamptz not null default now()
);

-- The latest result per subject, for the text with hash text_hash. `result`
-- holds the outcome, category names, a skip reason and the provider, never text.
create table moderation.screenings (
  subject_type text not null references moderation.screening_types (type),
  subject_id uuid not null,
  state text not null check (state in ('passed', 'flagged', 'error', 'skipped')),
  text_hash text not null check (text_hash ~ '^[0-9a-f]{64}$'),
  result jsonb not null default '{}'::jsonb,
  screened_at timestamptz not null default now(),
  primary key (subject_type, subject_id)
);

alter table moderation.screening_types enable row level security;
alter table moderation.screenings enable row level security;
revoke all on moderation.screening_types, moderation.screenings from public, anon, authenticated;
grant select, insert, update, delete on moderation.screening_types, moderation.screenings
  to service_role;

create function moderation.text_hash(body text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(text_hash.body, 'UTF8')), 'hex')
$$;

-- The provider time limit, kept between 1 and 20 seconds: a dispatcher run
-- waits on it per event, within an edge function's time.
create function moderation.screening_timeout_ms()
returns integer
language sql
stable
set search_path = ''
as $$
  select least(20000, greatest(1000, kernel.config_int('moderation.screening_timeout_ms', 8000)))
$$;

-- Opens a case on the subject, or joins the open one (as a report does), and
-- adds a snapshot as evidence to a new case, or to a joined one when asked.
create function moderation.screening_case(
  subject_type text, subject_id uuid, always_evidence boolean
)
returns uuid
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  s moderation.subject_types;
  scope record;
  snap jsonb;
  the_case uuid;
  opened boolean := false;
begin
  select * into s from moderation.subject_types x where x.type = screening_case.subject_type;
  select c.case_id into the_case from moderation.cases c
  where c.subject_type = s.type and c.subject_id = screening_case.subject_id and c.state = 'open';
  if the_case is null then
    execute format('select * from %s($1)', s.scope_fn::regproc)
      into scope using screening_case.subject_id;
    insert into moderation.cases (subject_type, subject_id, scope_kind, scope_id)
    values (s.type, screening_case.subject_id, scope.scope_kind, scope.scope_id)
    on conflict (subject_type, subject_id) where state = 'open' do nothing
    returning case_id into the_case;
    if the_case is null then
      select c.case_id into the_case from moderation.cases c
      where c.subject_type = s.type and c.subject_id = screening_case.subject_id
        and c.state = 'open';
    else
      opened := true;
      perform kernel.emit('case.opened', jsonb_build_object(
        'case_id', the_case, 'subject_type', s.type,
        'scope_kind', scope.scope_kind, 'scope_id', scope.scope_id));
    end if;
  end if;
  if opened or screening_case.always_evidence then
    execute format('select %s($1)', s.snapshot_fn::regproc) into snap
      using screening_case.subject_id;
    if snap is not null then
      insert into moderation.evidence (case_id, snapshot) values (the_case, snap);
    end if;
  end if;
  return the_case;
end
$$;

-- Hands a state to the subject's type. Moderation owns sanctions, so it
-- decides here whether a pass may release held content: not while the
-- author is suspended. Content still held after any answer but an error goes
-- to a moderator (a new case, or the open one joined).
create function moderation.apply_screening(subject_type text, subject_id uuid, state text)
returns void
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  t moderation.screening_types;
  owner uuid;
  release boolean;
  waits boolean;
begin
  select * into t from moderation.screening_types x where x.type = apply_screening.subject_type;
  execute format('select %s($1)', (select s.owner_fn::regproc from moderation.subject_types s
                                   where s.type = t.type))
    into owner using apply_screening.subject_id;
  release := not exists (
    select from moderation.sanctions x
    where x.account_id = owner and x.kind = 'suspension'
      and x.starts_at <= now() and x.until > now());
  execute format('select %s($1, $2, $3)', t.apply_fn::regproc)
    into waits using apply_screening.subject_id, apply_screening.state, release;
  if waits and apply_screening.state <> 'error' then
    perform moderation.screening_case(t.type, apply_screening.subject_id, false);
  end if;
end
$$;

-- Store the provider's answer for the text with hash `screened_hash`.
-- result: {"outcome": "pass" | "flag" | "skip" | "error", "categories": [...],
--          "reason": "...", "provider": "..."}.
-- Returns the subject's screening state, or 'stale' when the text has changed.
create function moderation.record_screening(
  subject_type text, subject_id uuid, screened_hash text, result jsonb
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  t moderation.screening_types;
  s moderation.subject_types;
  new_state text;
  clean jsonb;
  body text;
  prior moderation.screenings;
  rank constant jsonb := '{"error": 1, "skipped": 2, "passed": 3, "flagged": 4}';
  owner uuid;
  the_case uuid;
  hid integer;
begin
  select * into t from moderation.screening_types x where x.type = record_screening.subject_type;
  new_state := case record_screening.result ->> 'outcome'
    when 'pass' then 'passed' when 'flag' then 'flagged' when 'skip' then 'skipped'
    when 'error' then 'error' end;
  if t.type is null or record_screening.subject_id is null or new_state is null
     or jsonb_typeof(record_screening.result) <> 'object' then
    raise exception 'kv:invalid';
  end if;
  select * into s from moderation.subject_types x where x.type = t.type;

  -- Category names and a skip reason only (plain lowercase words), never
  -- anything else from the provider.
  clean := jsonb_build_object(
    'outcome', record_screening.result ->> 'outcome',
    'categories', coalesce((
      select jsonb_agg(c order by c) from (
        select distinct c from jsonb_array_elements_text(
          case when jsonb_typeof(record_screening.result -> 'categories') = 'array'
               then record_screening.result -> 'categories' else '[]' end) c
        where c ~ '^[a-z][a-z_/-]{0,63}$' limit 20) x), '[]'),
    'reason', case when record_screening.result ->> 'reason' ~ '^[a-z_]{1,32}$'
                   then record_screening.result ->> 'reason' end,
    'provider', case when record_screening.result ->> 'provider' ~ '^[a-z0-9_-]{1,32}$'
                     then record_screening.result ->> 'provider' end);

  -- Locks the subject, so an edit can't slip in between the check and the change.
  execute format('select %s($1)', t.text_fn::regproc) into body using record_screening.subject_id;
  if body is null or moderation.text_hash(body) is distinct from record_screening.screened_hash then
    return 'stale';
  end if;

  select * into prior from moderation.screenings x
  where x.subject_type = t.type and x.subject_id = record_screening.subject_id
  for update;
  if prior.text_hash = record_screening.screened_hash
     and (rank ->> prior.state)::integer >= (rank ->> new_state)::integer then
    -- This text has its answer, but the subject may have changed since (an
    -- edit back to this text), so apply the answer again. Idempotent. A
    -- repeated error still counts as an attempt, for the backlog's order.
    if prior.state = 'error' then
      update moderation.screenings x set screened_at = now()
      where x.subject_type = t.type and x.subject_id = record_screening.subject_id;
    end if;
    perform moderation.apply_screening(t.type, record_screening.subject_id, prior.state);
    return prior.state;
  end if;

  insert into moderation.screenings as x (subject_type, subject_id, state, text_hash, result)
  values (t.type, record_screening.subject_id, new_state, record_screening.screened_hash, clean)
  on conflict (subject_type, subject_id) do update
    set state = excluded.state, text_hash = excluded.text_hash, result = excluded.result,
        screened_at = now();

  -- Only a flag hides. Its case comes first, with the evidence, so that
  -- apply_screening below joins it rather than opening a second one.
  if new_state = 'flagged' then
    insert into moderation.hidden_subjects (subject_type, subject_id)
    values (t.type, record_screening.subject_id)
    on conflict do nothing;
    get diagnostics hid = row_count;
    execute format('select %s($1, true)', s.set_hidden_fn::regproc)
      using record_screening.subject_id;
    the_case := moderation.screening_case(t.type, record_screening.subject_id, true);
    if hid > 0 then
      execute format('select %s($1)', s.owner_fn::regproc) into owner
        using record_screening.subject_id;
      perform kernel.emit('content.hidden', jsonb_build_object(
        'subject_type', t.type, 'subject_id', record_screening.subject_id,
        'case_id', the_case, 'reason', 'screening',
        'recipients', case when owner is null then '[]'::jsonb
          else jsonb_build_array(jsonb_build_object('account', owner, 'role', 'author')) end));
    end if;
  end if;
  perform moderation.apply_screening(t.type, record_screening.subject_id, new_state);

  perform kernel.emit('screening.completed', jsonb_build_object(
    'subject_type', t.type, 'subject_id', record_screening.subject_id, 'state', new_state));
  return new_state;
end
$$;

-- What the server should send to the provider: the text and its hash, the
-- provider time limit, or no row when there is nothing to send. A subject
-- with no text is recorded as skipped, never passed. A text that already has
-- its final answer gets that answer applied again (see above).
create function moderation.screening_subject(subject_type text, subject_id uuid)
returns table (text text, text_hash text, timeout_ms integer)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  t moderation.screening_types;
  body text;
  hash text;
  prior moderation.screenings;
begin
  select * into t from moderation.screening_types s where s.type = screening_subject.subject_type;
  if not found or screening_subject.subject_id is null then
    raise exception 'kv:invalid';
  end if;
  execute format('select %s($1)', t.text_fn::regproc) into body using screening_subject.subject_id;
  if body is null then
    return;
  end if;
  hash := moderation.text_hash(body);
  if body = '' then
    perform moderation.record_screening(t.type, screening_subject.subject_id, hash,
      '{"outcome": "skip", "reason": "no_text"}');
    return;
  end if;
  select * into prior from moderation.screenings s
  where s.subject_type = t.type and s.subject_id = screening_subject.subject_id
    and s.text_hash = hash and s.state in ('passed', 'flagged', 'skipped');
  if found then
    perform moderation.apply_screening(t.type, screening_subject.subject_id, prior.state);
    return;
  end if;
  return query select body, hash, moderation.screening_timeout_ms();
end
$$;

revoke execute on function
  moderation.screening_timeout_ms(),
  moderation.text_hash(text), moderation.screening_case(text, uuid, boolean),
  moderation.apply_screening(text, uuid, text), moderation.screening_subject(text, uuid),
  moderation.record_screening(text, uuid, text, jsonb)
from public, anon, authenticated;
grant execute on function
  moderation.screening_timeout_ms(),
  moderation.text_hash(text), moderation.screening_case(text, uuid, boolean),
  moderation.apply_screening(text, uuid, text), moderation.screening_subject(text, uuid),
  moderation.record_screening(text, uuid, text, jsonb)
to service_role;

-- Posts and comments register -------------------------------------------------------

-- '' for a post with photos or a link but no text, or a source's subject
-- post: screening records it as skipped (and a skip applied again joins the
-- open case), so held content never waits without a case.
create function content.post_screening_text(subject_id uuid)
returns text
language sql
security definer
set search_path = ''
as $$
  select coalesce(p.text, '') from content.posts p
  where p.post_id = post_screening_text.subject_id
    and p.state <> 'deleted'
  for update
$$;

-- Store the state. A pass that may release frees a post held only for the
-- low trust tier, and post.published goes out again, now published; screening
-- it again finds the pass and changes nothing, so the loop ends there.
create function content.post_screened(subject_id uuid, screening text, release boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  p content.posts;
  released boolean;
begin
  select * into p from content.posts x where x.post_id = post_screened.subject_id for update;
  released := post_screened.screening = 'passed' and post_screened.release
    and p.state = 'held' and p.hold_reason = 'held_for_review';
  update content.posts x
  set screening_state = post_screened.screening,
      state = case when released then 'published' else x.state end,
      hold_reason = case when released then null else x.hold_reason end
  where x.post_id = p.post_id;
  if released then
    perform kernel.emit('post.published', jsonb_build_object(
      'post_id', p.post_id, 'author_actor_id', p.author_actor_id,
      'group_id', p.group_id, 'state', 'published'));
  end if;
  return not released and p.state = 'held' and p.hold_reason = 'held_for_review';
end
$$;

create function content.comment_screening_text(subject_id uuid)
returns text
language sql
security definer
set search_path = ''
as $$
  select c.text from content.comments c
  where c.comment_id = comment_screening_text.subject_id
    and c.state <> 'deleted'
  for update
$$;

-- As post_screened. A released comment's comment.created goes out again, now
-- published; it tells the post's author only while the post is still open to
-- the commenter and neither has hidden the other.
create function content.comment_screened(subject_id uuid, screening text, release boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  c content.comments;
  released boolean;
  post_account uuid;
  post_actor uuid;
begin
  select * into c from content.comments x
  where x.comment_id = comment_screened.subject_id for update;
  released := comment_screened.screening = 'passed' and comment_screened.release
    and c.state = 'held' and c.hold_reason = 'held_for_review';
  update content.comments x
  set screening_state = comment_screened.screening,
      state = case when released then 'published' else x.state end,
      hold_reason = case when released then null else x.hold_reason end
  where x.comment_id = c.comment_id;
  if released then
    select p.account_id, p.author_actor_id into post_account, post_actor
    from content.posts p where p.post_id = c.post_id;
    perform kernel.emit('comment.created', jsonb_build_object(
      'comment_id', c.comment_id, 'post_id', c.post_id,
      'author_actor_id', c.author_actor_id, 'state', 'published',
      'recipients', case
        when post_account is not null and post_account <> c.account_id
             and content.target_open_to(c.account_id, 'post', c.post_id)
             and not coalesce(graph.hidden_between(c.author_actor_id, post_actor), true)
          then jsonb_build_array(jsonb_build_object('account', post_account, 'role', 'post_author'))
        else '[]'::jsonb
      end));
  end if;
  return not released and c.state = 'held' and c.hold_reason = 'held_for_review';
end
$$;

revoke execute on function
  content.post_screening_text(uuid), content.post_screened(uuid, text, boolean),
  content.comment_screening_text(uuid), content.comment_screened(uuid, text, boolean)
from public, anon, authenticated;
grant execute on function
  content.post_screening_text(uuid), content.post_screened(uuid, text, boolean),
  content.comment_screening_text(uuid), content.comment_screened(uuid, text, boolean)
to service_role;

insert into moderation.screening_types (type, text_fn, apply_fn) values
  ('post', 'content.post_screening_text(uuid)', 'content.post_screened(uuid,text,boolean)'),
  ('comment', 'content.comment_screening_text(uuid)',
   'content.comment_screened(uuid,text,boolean)');

-- api (server only) ---------------------------------------------------------------------

create function api.screening_subject(subject_type text, subject_id uuid)
returns table (text text, text_hash text, timeout_ms integer)
language sql
security definer
set search_path = ''
as $$
  select * from moderation.screening_subject(
    screening_subject.subject_type, screening_subject.subject_id)
$$;

create function api.record_screening(
  subject_type text, subject_id uuid, text_hash text, result jsonb
)
returns text
language sql
security definer
set search_path = ''
as $$
  select moderation.record_screening(
    record_screening.subject_type, record_screening.subject_id, record_screening.text_hash,
    record_screening.result)
$$;

revoke execute on function
  api.screening_subject(text, uuid), api.record_screening(text, uuid, text, jsonb)
from public, anon, authenticated;
grant execute on function
  api.screening_subject(text, uuid), api.record_screening(text, uuid, text, jsonb)
to service_role;

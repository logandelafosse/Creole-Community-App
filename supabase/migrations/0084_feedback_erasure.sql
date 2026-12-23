-- 0084 Help and feedback: erase a deleted account's feedback in the private repo
-- (owner's decision "Erase", 2026-12-23; PRD "Help and feedback" section 7, item 7).
--
-- The app promises that a deleted account's content is erased for good when its
-- waiting time ends. Until now the purge (step 85) removed the account's items
-- here and left their text in the private GitHub repo, unlinked. Now the purge
-- also queues each item for the feedback-erase function, which blanks the issue
-- (fixed title and body, labels that only meant something for the member taken
-- off), closes it and locks it.
--
-- * feedback.erasures: one row per item to erase: its reference, its issue
--   number (null when the item was still pending: send-feedback may have filed
--   it without recording the number, so the function looks for it by
--   reference), and the item's admission time, where that look starts. No
--   account id and no member text. RLS on, no grants.
-- * A before-delete trigger on feedback.submissions queues a member's item
--   whenever its row goes: the purge's step 85, and also an account deleted
--   outside the purge (identity.cleanup_pending deletes auth.users for stale
--   pending_invite and turned-down pending_approval accounts, and a dashboard
--   delete does the same), whose rows go by cascade. Visitors' items are not
--   queued. The trigger is the only writer, so an item is queued once.
-- * feedback.issue_links: when feedback.prune_tick deletes a member's item past
--   feedback.keep_days (365) that has an issue, it keeps a slim link (account,
--   reference, issue number, admission time; no text), because the issue still
--   holds the text. A before-delete trigger queues the link's erasure when it
--   goes: with the account (step 85, or the cascade when the account is deleted
--   any other way). RLS on, no grants. The prune itself queues nothing.
-- * feedback.purge_account (step 85, same signature): deletes the account's
--   member code, links and items; the triggers queue them, in the purge's
--   transaction.
-- * api.next_feedback_erasures() (service role): takes up to feedback.erase_batch
--   undone rows, those never tried or tried longest ago first, and leases them
--   for 10 minutes (attempted_at), so two runs never take the same row.
-- * api.record_feedback_erasure(erasure, outcome, error) (service role): counts
--   the try (attempts counts recorded tries, not takes, so a row taken but never
--   tried is not counted); an outcome (erased; gone: GitHub answered 404 or 410
--   and a look-up by reference found no issue; not_filed: a pending item with no
--   issue) finishes the row; an error (a code, with GitHub's status) keeps it
--   for the next run.
-- * feedback.erase_tick(), twice a day at 09:10 and 21:10 UTC (cron
--   kv-feedback-erase), the first after the 09:00 purge, so an outage delays an
--   erasure by half a day: posts to feedback-erase with the cron secret, like
--   identity.purge_tick. A run takes batches until the queue is empty or its
--   time is spent. Its runs are recorded as feedback-erase (job_feedback_erase).
-- * feedback.prune_tick (same signature) keeps the links above and deletes
--   finished erasures after feedback.erasure_keep_days (30).
-- * ops.run_check (as 0080, every branch kept) gains the queue feedback.erasures:
--   feedback_unerased warns when an item has waited 26 hours and fails at 2 days.
--
-- Visitors' items have no account, so no account deletion erases them; they go
-- with feedback.keep_days like every row, and their issues stay (owner's call). Editing an issue leaves its earlier
-- versions in GitHub's edit history, readable by anyone with read access to the
-- private repo; deleting those, or the issue, is the owner's step
-- (docs/runbook/feedback.md, "Erasing feedback when an account is deleted").
--
-- No domain_events row: no other module acts on it. Every new or changed
-- function is revoked by name from PUBLIC and the API roles (see 0079).

insert into kernel.config (key, value) values
  -- Items one feedback-erase run takes; the rest wait for the next run.
  ('feedback.erase_batch', '25'),
  -- Days a finished erasure row is kept.
  ('feedback.erasure_keep_days', '30')
on conflict (key) do nothing;

create table feedback.erasures (
  erasure_id bigint generated always as identity primary key,
  reference text not null
    check (reference ~ '^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}$'),
  -- Null: the item was pending, so the function looks the issue up by reference.
  issue_number integer check (issue_number >= 1),
  -- The item's admission; a look-up by reference starts here.
  since timestamptz not null,
  queued_at timestamptz not null default now(),
  -- Tries, counted by api.record_feedback_erasure.
  attempts integer not null default 0 check (attempts >= 0),
  -- The last take (a 10-minute lease).
  attempted_at timestamptz,
  -- The last failure's code, with GitHub's status (provider_config:401); never text.
  last_error text check (last_error ~ '^[a-z_]{1,40}(:[0-9]{3})?$'),
  outcome text check (outcome in ('erased', 'gone', 'not_filed')),
  done_at timestamptz,
  check ((outcome is null) = (done_at is null))
);
alter table feedback.erasures enable row level security;
revoke all on feedback.erasures from public, anon, authenticated, service_role;

create index erasures_undone on feedback.erasures (queued_at) where done_at is null;
create index erasures_done on feedback.erasures (done_at) where done_at is not null;

-- Links to pruned items' issues ------------------------------------------------------

-- A member's item that feedback.prune_tick deleted after feedback.keep_days
-- while its issue still holds the text. One row per item; no text.
create table feedback.issue_links (
  reference text primary key
    check (reference ~ '^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}$'),
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  issue_number integer not null check (issue_number >= 1),
  -- The item's admission; a look-up by reference starts here.
  admitted_at timestamptz not null,
  linked_at timestamptz not null default now()
);
alter table feedback.issue_links enable row level security;
revoke all on feedback.issue_links from public, anon, authenticated, service_role;

create index issue_links_account on feedback.issue_links (account_id);

-- Queuing: whenever a member's item or link goes --------------------------------------

-- A member's item: queued unless feedback.prune_tick is deleting it (it sets
-- kv.feedback_pruning for its own transaction and keeps a link instead).
create function feedback.queue_item_erasure()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.account_id is not null
     and coalesce(current_setting('kv.feedback_pruning', true), '') <> 'on' then
    insert into feedback.erasures (reference, issue_number, since)
    values (old.reference, old.issue_number, old.created_at);
  end if;
  return old;
end
$$;

create function feedback.queue_link_erasure()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into feedback.erasures (reference, issue_number, since)
  values (old.reference, old.issue_number, old.admitted_at);
  return old;
end
$$;

create trigger queue_erasure before delete on feedback.submissions
  for each row execute function feedback.queue_item_erasure();
create trigger queue_erasure before delete on feedback.issue_links
  for each row execute function feedback.queue_link_erasure();

-- Purge step 85: delete; the triggers queue ---------------------------------------------

create or replace function feedback.purge_account(account uuid)
returns void
language sql
set search_path = ''
as $$
  delete from feedback.member_codes c where c.account_id = purge_account.account;
  delete from feedback.issue_links l where l.account_id = purge_account.account;
  delete from feedback.submissions s where s.account_id = purge_account.account;
$$;

-- Taking and recording erasures --------------------------------------------------------

-- Up to feedback.erase_batch (1 to 100) undone rows not taken in the last 10
-- minutes (a run lasts at most about 150 seconds), never tried or tried longest
-- ago first. A take only leases the row; api.record_feedback_erasure counts the try.
create function feedback.next_feedback_erasures()
returns table (erasure_id bigint, reference text, issue_number integer, since timestamptz)
language sql
volatile
set search_path = ''
as $$
  with picked as (
    select x.erasure_id
    from feedback.erasures x
    where x.done_at is null
      and (x.attempted_at is null or x.attempted_at < now() - interval '10 minutes')
    order by x.attempted_at nulls first, x.queued_at, x.erasure_id
    limit least(100, greatest(1, kernel.config_int('feedback.erase_batch', 25)))
    for update skip locked
  )
  update feedback.erasures x
  set attempted_at = now()
  from picked
  where x.erasure_id = picked.erasure_id
  returning x.erasure_id, x.reference, x.issue_number, x.since
$$;

-- Either an outcome, which finishes the row (a finished row stays finished), or
-- an error code, kept for the next run. Either counts one attempt.
create function feedback.record_feedback_erasure(erasure bigint, outcome text, error text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if record_feedback_erasure.erasure is null
     or (record_feedback_erasure.outcome is null) = (record_feedback_erasure.error is null)
     or record_feedback_erasure.outcome not in ('erased', 'gone', 'not_filed')
     or record_feedback_erasure.error !~ '^[a-z_]{1,40}(:[0-9]{3})?$' then
    raise exception 'kv:invalid';
  end if;
  update feedback.erasures x
  set attempts = x.attempts + 1,
      outcome = record_feedback_erasure.outcome,
      done_at = case when record_feedback_erasure.outcome is not null then now() end,
      last_error = record_feedback_erasure.error
  where x.erasure_id = record_feedback_erasure.erasure and x.done_at is null;
  if not found and not exists (
       select from feedback.erasures x where x.erasure_id = record_feedback_erasure.erasure) then
    raise exception 'kv:not_found';
  end if;
end
$$;

-- The twice-daily run --------------------------------------------------------------------

-- Calls feedback-erase with the cron secret, like identity.purge_tick (same
-- Vault secrets; does nothing until they exist). Waits up to 150 seconds, as
-- long as a run may take.
create function feedback.erase_tick()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  base_url text;
  secret text;
begin
  if to_regclass('vault.decrypted_secrets') is null or not exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'net' and p.proname = 'http_post'
  ) then
    return null;
  end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into base_url using 'kv_functions_url';
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into secret using 'kv_cron_secret';
  if base_url is null or secret is null then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base_url, '/') || '/feedback-erase',
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
    timeout_milliseconds := 150000
  );
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-feedback-erase', '10 9,21 * * *', 'select feedback.erase_tick()');
  end if;
end
$$;

-- Retention: links for pruned items; finished erasures go after erasure_keep_days ------

-- As 0080, with two changes: a member's item it deletes that has an issue
-- leaves a link in feedback.issue_links (stats issues_linked) and queues no
-- erasure; and finished erasures past feedback.erasure_keep_days are deleted
-- (stats erasures_deleted, erasure_keep_days).
create or replace function feedback.prune_tick()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  reply_days constant integer := greatest(1, kernel.config_int('feedback.reply_email_keep_days', 90));
  shot_days constant integer := greatest(1, kernel.config_int('feedback.screenshot_keep_days', 180));
  keep_days constant integer := greatest(1, kernel.config_int('feedback.keep_days', 365));
  erasure_days constant integer := greatest(1, kernel.config_int('feedback.erasure_keep_days', 30));
  deleted bigint;
  linked bigint;
  erasures bigint;
  replies bigint;
  ips bigint;
  shots bigint;
  run_id bigint;
begin
  -- For this transaction only: feedback.queue_item_erasure keeps out of the way.
  perform set_config('kv.feedback_pruning', 'on', true);
  with gone as (
    delete from feedback.submissions s where s.created_at < now() - make_interval(days => keep_days)
    returning s.account_id, s.reference, s.issue_number, s.created_at
  ), links as (
    insert into feedback.issue_links (account_id, reference, issue_number, admitted_at)
    select g.account_id, g.reference, g.issue_number, g.created_at
    from gone g
    where g.account_id is not null and g.issue_number is not null
    on conflict (reference) do nothing
    returning 1
  )
  select (select count(*) from gone), (select count(*) from links) into deleted, linked;
  perform set_config('kv.feedback_pruning', 'off', true);
  update feedback.submissions s set reply_email = null
  where s.reply_email is not null and s.created_at < now() - make_interval(days => reply_days);
  get diagnostics replies = row_count;
  update feedback.submissions s set ip_hash = null
  where s.ip_hash is not null and s.created_at < now() - interval '2 days';
  get diagnostics ips = row_count;
  -- The files become orphans, which media-cleanup removes.
  update feedback.submissions s set screenshot_media_ids = '{}'
  where cardinality(s.screenshot_media_ids) > 0
    and s.created_at < now() - make_interval(days => shot_days);
  get diagnostics shots = row_count;
  -- Finished erasures: the issue is already blank; the row only shows it was done.
  delete from feedback.erasures x
  where x.done_at is not null and x.done_at < now() - make_interval(days => erasure_days);
  get diagnostics erasures = row_count;
  run_id := kernel.start_job('feedback_prune');
  perform kernel.finish_job(run_id, 'ok', jsonb_build_object(
    'rows_deleted', deleted, 'issues_linked', linked, 'reply_emails_cleared', replies, 'ip_hashes_cleared', ips,
    'screenshot_lists_emptied', shots, 'erasures_deleted', erasures, 'keep_days', keep_days,
    'reply_email_keep_days', reply_days, 'screenshot_keep_days', shot_days,
    'erasure_keep_days', erasure_days));
  return run_id;
end
$$;


revoke all on function
  feedback.purge_account(uuid), feedback.next_feedback_erasures(), feedback.record_feedback_erasure(bigint, text, text),
  feedback.erase_tick(), feedback.prune_tick(), feedback.queue_item_erasure(),
  feedback.queue_link_erasure()
from public, anon, authenticated, service_role;

-- api: for the feedback-erase Edge Function, service role only -----------------------

create function api.next_feedback_erasures()
returns table (erasure_id bigint, reference text, issue_number integer, since timestamptz)
language sql
security definer
set search_path = ''
as $$
  select * from feedback.next_feedback_erasures()
$$;

create function api.record_feedback_erasure(erasure bigint, outcome text, error text)
returns void
language sql
security definer
set search_path = ''
as $$
  select feedback.record_feedback_erasure(record_feedback_erasure.erasure, record_feedback_erasure.outcome,
    record_feedback_erasure.error)
$$;

revoke execute on function
  api.next_feedback_erasures(), api.record_feedback_erasure(bigint, text, text)
from public, anon, authenticated;
grant execute on function
  api.next_feedback_erasures(), api.record_feedback_erasure(bigint, text, text)
to service_role;

-- Health checks --------------------------------------------------------------------------

insert into ops.expectations
  (key, kind, subject, cron_job, watched, warn_after, fail_after, fail_count, level, owner, runbook)
values
  ('job_feedback_erase', 'job', 'feedback-erase', 'kv-feedback-erase', true,
   '13 hours', '16 hours', 1, 'ticket', 'logan', 'docs/runbook/job-failure.md'),
  ('feedback_unerased', 'queue', 'feedback.erasures', null, true,
   '26 hours', '2 days', 1, 'ticket', 'logan', 'docs/runbook/feedback.md');

-- As 0080, with one more queue: feedback_unerased, the oldest undone erasure.
create or replace function ops.run_check(e ops.expectations)
returns table (status text, level text, observed bigint, items bigint, detail text)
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

  elsif e.kind = 'queue' then
    select now() - min(c.opened_at),
           count(*) filter (where c.opened_at < now() - warn_after)
    into age, n
    from moderation.cases c
    where c.state = 'open';
    p := (ops.grade(age, warn_after, fail_after), e.level,
          coalesce(extract(epoch from age), 0)::bigint, n, 'oldest_open_seconds')::ops.part;
  end if;

  return query select p.status, p.level, p.observed, p.items, p.detail;
end
$$;

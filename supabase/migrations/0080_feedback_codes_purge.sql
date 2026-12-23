-- 0080 Help and feedback: member codes, the purge step, the prune job and the
-- owner's lookups (FB4; PRD "Help and feedback" 3.3, 3.8, 3.11).
--
-- * feedback.member_codes: one code per account, M- and five characters from
--   the reference alphabet, drawn at random and retried on a unique violation.
--   It tells the team which items came from the same member without naming the
--   account. feedback.member_code_for(account) returns it, making it on first
--   use; with feedback.attach_member_code off it makes and returns nothing.
--   admit_feedback (redefined below, same signature and lock) now returns it
--   for a member's problem; ideas carry none (the owner's pick), nor do
--   visitors. The member-callable api.feedback_member_code() for the review
--   screen waits on the owner (it needs a write_listed exemption).
-- * feedback.purge_account(account): purge step 85, after moderation (80) and
--   before media (90), which then drops the media rows. Removes the account's
--   code and items. The text stays in the private repo, unlinked (PRD 7, item 7).
-- * feedback.prune_tick(), daily (cron kv-feedback-prune, before media-cleanup
--   at 09:30 so emptied screenshots become orphans the same morning): clears
--   reply addresses past feedback.reply_email_keep_days, IP hashes past 2 days
--   (the per-IP limit counts today only), screenshot lists past
--   feedback.screenshot_keep_days, and deletes items past feedback.keep_days.
--   A length under 1 day is raised to 1, so a typo cannot clear today's items.
--   Records its run as feedback_prune with the counts (job_feedback_prune).
-- * The health check's queue branch also measures feedback.submissions: the
--   oldest pending item (feedback_unsent; docs/runbook/feedback.md).
-- * feedback.contact_for(reference) and feedback.screenshots_for(reference):
--   for the owner's scripts (SQL editor or the database URL), no API grants.
--
-- Every function here is revoked by name from PUBLIC and the API roles (see
-- 0079); the cron job and the purge runner run them as the owner.

create table feedback.member_codes (
  account_id uuid primary key references identity.accounts (account_id) on delete cascade,
  code text not null unique check (code ~ '^M-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$'),
  created_at timestamptz not null default now()
);
alter table feedback.member_codes enable row level security;
revoke all on feedback.member_codes from public, anon, authenticated, service_role;

-- The unsent-feedback check reads the oldest pending item.
create index submissions_pending on feedback.submissions (created_at) where state = 'pending';

-- Member codes ---------------------------------------------------------------------------

-- A random code, M-XXXXX, from the reference alphabet. The caller retries on a
-- unique violation.
create function feedback.new_member_code()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  alphabet constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  -- As feedback.new_reference: bytes 0 to 4 of a strong random uuid.
  bytes bytea := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  out text := 'M-';
begin
  for i in 0..4 loop
    out := out || substr(alphabet, 1 + get_byte(bytes, i) % 31, 1);
  end loop;
  return out;
end
$$;

-- The account's code, made on first use; null for no account, or while
-- feedback.attach_member_code is off (then nothing is made).
create function feedback.member_code_for(account uuid)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  found_code text;
  tries integer := 0;
begin
  if member_code_for.account is null
     or not feedback.flag(kernel.config('feedback.attach_member_code'), true) then
    return null;
  end if;
  loop
    select c.code into found_code from feedback.member_codes c
    where c.account_id = member_code_for.account;
    if found_code is not null then
      return found_code;
    end if;
    tries := tries + 1;
    begin
      -- A concurrent first use for the same account waits on the key, then
      -- does nothing; the next turn reads its code.
      insert into feedback.member_codes (account_id, code)
      values (member_code_for.account, feedback.new_member_code())
      on conflict (account_id) do nothing
      returning code into found_code;
      if found_code is not null then
        return found_code;
      end if;
    exception
      when unique_violation then
        -- The code was taken: draw another.
        if tries >= 10 then
          raise;
        end if;
      when foreign_key_violation then
        raise exception 'kv:not_found';
    end;
    if tries >= 10 then
      raise exception 'kv:conflict';
    end if;
  end loop;
end
$$;

create or replace function feedback.answer(s feedback.submissions, first_try boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  -- admit_feedback adds the member code.
  select jsonb_build_object('submission_id', (answer.s).submission_id,
    'reference', (answer.s).reference, 'state', (answer.s).state,
    'first_try', answer.first_try, 'member_code', null, 'created_at', (answer.s).created_at)
$$;

-- As 0079, but every answer carries the member's code for a problem
-- (feedback.member_code_for, made on first use), null for an idea or a visitor.
create or replace function feedback.admit_feedback(
  key uuid, account uuid, device text, ip_hash text, kind text, area text, crash boolean,
  allow_email boolean, reply_email text, screenshots uuid[])
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  visitor constant boolean := admit_feedback.account is null;
  shots constant uuid[] := coalesce(admit_feedback.screenshots, '{}');
  is_crash constant boolean := coalesce(admit_feedback.crash, false);
  reply constant text := nullif(btrim(admit_feedback.reply_email), '');
  today constant timestamptz := feedback.midnight(0);
  hour_ago constant timestamptz := now() - interval '1 hour';
  existing feedback.submissions;
  inserted boolean := false;
  tries integer;
  state text;
begin
  if admit_feedback.key is null
     or (admit_feedback.account is null) = (admit_feedback.device is null)
     or admit_feedback.kind is null or admit_feedback.kind not in ('problem', 'idea')
     or (admit_feedback.area is not null and admit_feedback.area not in (
           'home', 'news', 'events', 'library', 'community', 'messages', 'profile', 'settings',
           'sign_in', 'other'))
     or (is_crash and admit_feedback.kind <> 'problem')
     or array_position(shots, null) is not null
     or cardinality(shots) <> (select count(distinct s) from unnest(shots) s)
     or (visitor and (admit_feedback.device !~ '^[0-9a-f]{64}$'
                      or coalesce(admit_feedback.ip_hash !~ '^[0-9a-f]{64}$', true)
                      or cardinality(shots) > 0
                      or length(reply) > 254
                      or reply !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'))
     or (not visitor and reply is not null) then
    raise exception 'kv:invalid';
  end if;

  -- One admission at a time, for every sender: the per-IP and hourly limits
  -- are shared, so a lock per sender would let parallel sends from two devices
  -- (or many senders) both count before either commits. Held to commit; under
  -- read committed, each count below then sees every earlier admission.
  perform pg_advisory_xact_lock(hashtextextended('feedback.admit', 0));

  -- Twice at most: a send with the same key that commits outside this lock can
  -- win the insert below; the second round then finds its row.
  for turn in 1..2 loop
    select s.* into existing from feedback.submissions s
    where s.idempotency_key = admit_feedback.key
    for update;
    if found then
      if existing.account_id is distinct from admit_feedback.account
         or existing.device_hash is distinct from admit_feedback.device then
        raise exception 'kv:forbidden';
      end if;
      if existing.state = 'pending' then
        update feedback.submissions s set attempts = s.attempts + 1
        where s.submission_id = existing.submission_id
        returning s.* into existing;
      end if;
      return feedback.answer(existing, false) || jsonb_build_object('member_code',
        case when existing.kind = 'problem' then feedback.member_code_for(existing.account_id) end);
    end if;

    if not feedback.flag(kernel.config('feedback.enabled'), true)
       or (visitor and not feedback.flag(kernel.config('feedback.visitor_enabled'), true)) then
      raise exception 'kv:feedback_off';
    end if;
    if not visitor then
      select a.access_state into state from identity.accounts a
      where a.account_id = admit_feedback.account;
      if not found then
        raise exception 'kv:not_found';
      end if;
      -- An under-age account can use nothing but its gate, feedback included.
      if state = 'age_ineligible' then
        raise exception 'kv:forbidden';
      end if;
    end if;
    if cardinality(shots) > 0 then
      if not feedback.flag(kernel.config('feedback.screenshots_enabled'), true)
         or cardinality(shots) > kernel.config_int('feedback.max_screenshots', 3) then
        raise exception 'kv:invalid';
      end if;
      -- TODO(FB5): also require m.purpose = 'feedback' once that media purpose exists.
      if (select count(*) from media.media m
          where m.media_id = any (shots) and m.owner_account_id = admit_feedback.account)
         <> cardinality(shots) then
        raise exception 'kv:not_found';
      end if;
    end if;

    if (select count(*) from feedback.submissions s where s.created_at > hour_ago)
         >= kernel.config_int('feedback.global_hourly_cap', 60) then
      raise exception 'kv:rate_limited';
    end if;
    if visitor then
      if (select count(*) from feedback.submissions s
          where s.account_id is null and s.created_at > hour_ago)
           >= kernel.config_int('feedback.visitor_hourly_cap', 20)
         or (select count(*) from feedback.submissions s
             where s.device_hash = admit_feedback.device and s.created_at >= today)
           >= kernel.config_int('feedback.visitor_daily_limit', 2)
         or (select count(*) from feedback.submissions s
             where s.ip_hash = admit_feedback.ip_hash and s.created_at >= today)
           >= kernel.config_int('feedback.visitor_ip_daily_limit', 10) then
        raise exception 'kv:rate_limited';
      end if;
    elsif (select count(*) from feedback.submissions s
           where s.account_id = admit_feedback.account and s.created_at >= today)
          >= kernel.config_int('feedback.daily_limit', 5)
             + (case when is_crash
                  then greatest(0, kernel.config_int('feedback.daily_limit_crash_extra', 2))
                  else 0 end) then
      raise exception 'kv:rate_limited';
    end if;

    tries := 0;
    loop
      tries := tries + 1;
      begin
        insert into feedback.submissions (idempotency_key, account_id, device_hash, ip_hash, kind,
          area, crash, reference, allow_email, reply_email, screenshot_media_ids)
        values (admit_feedback.key, admit_feedback.account, admit_feedback.device,
          case when visitor then admit_feedback.ip_hash end, admit_feedback.kind,
          admit_feedback.area, is_crash, feedback.new_reference(),
          not visitor and coalesce(admit_feedback.allow_email, false),
          case when visitor then reply end, shots)
        on conflict (idempotency_key) do nothing
        returning * into existing;
        inserted := found;
        exit;
      exception when unique_violation then
        -- The reference was taken: draw another.
        if tries >= 10 then
          raise;
        end if;
      end;
    end loop;
    if inserted then
      return feedback.answer(existing, true) || jsonb_build_object('member_code',
        case when existing.kind = 'problem' then feedback.member_code_for(existing.account_id) end);
    end if;
  end loop;
  raise exception 'kv:forbidden';
end
$$;

-- Purge step 85 --------------------------------------------------------------------------

create function feedback.purge_account(account uuid)
returns void
language sql
set search_path = ''
as $$
  delete from feedback.member_codes c where c.account_id = purge_account.account;
  delete from feedback.submissions s where s.account_id = purge_account.account;
$$;

insert into kernel.purge_steps (sort, module, fn) values
  (85, 'feedback', 'feedback.purge_account(uuid)');

-- The prune job --------------------------------------------------------------------------

create function feedback.prune_tick()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  reply_days constant integer := greatest(1, kernel.config_int('feedback.reply_email_keep_days', 90));
  shot_days constant integer := greatest(1, kernel.config_int('feedback.screenshot_keep_days', 180));
  keep_days constant integer := greatest(1, kernel.config_int('feedback.keep_days', 365));
  deleted bigint;
  replies bigint;
  ips bigint;
  shots bigint;
  run_id bigint;
begin
  delete from feedback.submissions s where s.created_at < now() - make_interval(days => keep_days);
  get diagnostics deleted = row_count;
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
  run_id := kernel.start_job('feedback_prune');
  perform kernel.finish_job(run_id, 'ok', jsonb_build_object(
    'rows_deleted', deleted, 'reply_emails_cleared', replies, 'ip_hashes_cleared', ips,
    'screenshot_lists_emptied', shots, 'keep_days', keep_days,
    'reply_email_keep_days', reply_days, 'screenshot_keep_days', shot_days));
  return run_id;
end
$$;

insert into ops.expectations
  (key, kind, subject, cron_job, watched, warn_after, fail_after, fail_count, level, owner, runbook)
values
  ('job_feedback_prune', 'job', 'feedback_prune', 'kv-feedback-prune', true,
   '25 hours', '28 hours', 1, 'ticket', 'logan', 'docs/runbook/job-failure.md'),
  ('feedback_unsent', 'queue', 'feedback.submissions', null, true,
   '10 minutes', '1 hour', 1, 'ticket', 'logan', 'docs/runbook/feedback.md');

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-feedback-prune', '20 9 * * *', 'select feedback.prune_tick()');
  end if;
end
$$;

-- The owner's lookups --------------------------------------------------------------------

-- The address to answer an item at: the account's email when the member said
-- yes (allow_email), or the visitor's reply address; null otherwise. The
-- reference is read in any case, spaces trimmed.
create function feedback.contact_for(reference text)
returns text
language sql
stable
set search_path = ''
as $$
  select case when s.account_id is null then s.reply_email
              when s.allow_email then (select u.email::text from auth.users u where u.id = s.account_id)
         end
  from feedback.submissions s
  where s.reference = upper(btrim(contact_for.reference))
$$;

-- Where an item's screenshots are, in the item's order, for signed links (PRD
-- 3.5). A screenshot whose media row is gone is left out.
create function feedback.screenshots_for(reference text)
returns table (bucket text, path text)
language sql
stable
set search_path = ''
as $$
  select m.bucket, m.path
  from feedback.submissions s
  cross join lateral unnest(s.screenshot_media_ids) with ordinality as u (media_id, n)
  join media.media m on m.media_id = u.media_id
  where s.reference = upper(btrim(screenshots_for.reference))
  order by u.n
$$;

revoke all on function
  feedback.new_member_code(), feedback.member_code_for(uuid), feedback.purge_account(uuid),
  feedback.prune_tick(), feedback.contact_for(text), feedback.screenshots_for(text)
from public, anon, authenticated, service_role;

-- Health checks: the queue branch measures feedback.submissions too ----------------------

-- As 0062, with one more queue: feedback_unsent, the oldest pending item.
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

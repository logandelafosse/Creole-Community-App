-- 0079 Help and feedback: the feedback schema (FB3; PRD "Help and feedback" 3.3).
--
-- A member or a visitor sends a problem or an idea from the app; the
-- send-feedback Edge Function (FB7) admits it here, files it as an issue in a
-- private GitHub repo, then records the issue number. Each item has a
-- reference (XXX-XXX) the sender sees; it is not the issue number, so it gives
-- no count of feedback away.
--
-- The member's text is not stored in the database: it goes from the phone
-- through the function's memory to GitHub. No column here holds it, so it is
-- kept out of domain_events, logs and backups.
--
-- * feedback.submissions: one row per item, keyed by an idempotency key the
--   phone makes once per item, so a retry finds the same row and reference.
--   RLS on, no policies, no grants: only the functions below reach it.
-- * api.admit_feedback (service role): returns the row for a known key (a
--   pending retry counts one more attempt), else checks the switches, the
--   screenshots and the limits, and inserts. Concurrent sends with one key
--   resolve to one row (unique key, insert ... on conflict do nothing).
-- * api.record_feedback_issue (service role): marks a pending item sent.
-- * api.feedback_quota (members) and api.feedback_settings (anyone): the
--   values the app's screens show.
--
-- Not here: member codes, the purge step, contact and screenshot lookups and
-- the prune job (FB4); the feedback media purpose and its referrer row (FB5).
--
-- Not moderation.admit: it refuses accounts that are not active and callers
-- with no auth.uid(), and feedback must reach the team from a suspended member,
-- an account at the gate, or a visitor ("I can't get in"). The limits below
-- are the gate. Only an under-age (age_ineligible) account is refused, as it is
-- by every api function but its gate. No function here has a write-RPC prefix
-- or is a member-callable write, so no exemption is needed. No domain_events
-- row: no other module acts on feedback (invariant 4).
--
-- Limits are placeholders until Logan confirms them (PRD section 7). A member's
-- day is a calendar day in identity.day_time_zone. The crash exception is a
-- higher cap for items marked as a crash, not a check: a member may send
-- daily_limit items a day, or up to daily_limit + daily_limit_crash_extra when
-- the extra ones are crash items.
--
-- A visitor's per-IP count is per local day in identity.day_time_zone too
-- (created_at >= midnight there). The function that makes ip_hash (FB7) must
-- change its daily salt at that same local midnight, not at UTC midnight;
-- otherwise one IP gets two hashes in one counting day and twice its limit.
--
-- Admissions are serialised: every new item takes one transaction-level
-- advisory lock (feedback.admit), shared by all senders, before it counts the
-- limits, so parallel sends cannot both pass a shared limit (per IP, per hour).
-- Volume is low (global_hourly_cap), so the wait is short.

insert into kernel.config (key, value) values
  ('feedback.enabled', 'true'),
  ('feedback.visitor_enabled', 'true'),
  ('feedback.attach_member_code', 'true'),
  ('feedback.screenshots_enabled', 'true'),
  ('feedback.daily_limit', '5'),
  ('feedback.daily_limit_crash_extra', '2'),
  ('feedback.visitor_daily_limit', '2'),
  ('feedback.visitor_ip_daily_limit', '10'),
  ('feedback.global_hourly_cap', '60'),
  ('feedback.visitor_hourly_cap', '20'),
  ('feedback.max_text_chars', '2000'),
  ('feedback.max_screenshots', '3'),
  ('feedback.github_timeout_ms', '8000'),
  ('feedback.reply_email_keep_days', '90'),
  ('feedback.screenshot_keep_days', '180'),
  ('feedback.keep_days', '365')
on conflict (key) do nothing;

create schema if not exists feedback;
revoke all on schema feedback from public, anon, authenticated;
grant usage on schema feedback to service_role;

-- No `alter default privileges in schema feedback revoke ...`: a per-schema
-- default can only add to the global one, so it would not take away PUBLIC's
-- execute on a new function. Each function below is revoked by name, and
-- every later migration that adds one to this schema must do the same
-- (116_feedback.test.sql checks every feedback function).

-- Tables ---------------------------------------------------------------------------------

create table feedback.submissions (
  submission_id uuid primary key default gen_random_uuid(),
  -- Made on the phone, one per item, kept through every retry.
  idempotency_key uuid not null unique,
  -- A member's item; null for a visitor.
  account_id uuid references identity.accounts (account_id) on delete cascade,
  -- SHA-256 (hex) of a visitor's device ID; null for a member.
  device_hash text check (device_hash ~ '^[0-9a-f]{64}$'),
  -- Visitors only: SHA-256 (hex) of the IP with a daily salt, made by the
  -- function. Cleared after 2 days by the prune job (FB4).
  ip_hash text check (ip_hash ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('problem', 'idea')),
  -- "Where in the app?", or null.
  area text check (area in ('home', 'news', 'events', 'library', 'community', 'messages',
                            'profile', 'settings', 'sign_in', 'other')),
  crash boolean not null default false,
  reference text not null unique
    check (reference ~ '^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}$'),
  state text not null default 'pending' check (state in ('pending', 'sent')),
  attempts integer not null default 1 check (attempts >= 1),
  issue_number integer check (issue_number >= 1),
  -- A member's yes to an email reply at the account's own address.
  allow_email boolean not null default false,
  -- Visitors only: an address for a reply. Cleared by the prune job (FB4).
  reply_email text check (length(reply_email) <= 254),
  -- Registered in media.referrers with the feedback media purpose (FB5).
  screenshot_media_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  check ((account_id is null) <> (device_hash is null)),
  check (account_id is null or (ip_hash is null and reply_email is null)),
  check (device_hash is null or (allow_email = false and screenshot_media_ids = '{}')),
  check (crash = false or kind = 'problem'),
  check ((state = 'sent') = (issue_number is not null and sent_at is not null))
);
alter table feedback.submissions enable row level security;
revoke all on feedback.submissions from public, anon, authenticated, service_role;

-- The limit counts: per account and per device per day, per IP per day, and
-- everything (or every visitor) in the last hour.
create index submissions_account_created on feedback.submissions (account_id, created_at)
  where account_id is not null;
create index submissions_device_created on feedback.submissions (device_hash, created_at)
  where device_hash is not null;
create index submissions_ip_created on feedback.submissions (ip_hash, created_at)
  where ip_hash is not null;
create index submissions_created on feedback.submissions (created_at);

-- Helpers --------------------------------------------------------------------------------

-- A boolean config value, or the fallback when the row is missing or not a boolean.
create function feedback.flag(value jsonb, fallback boolean)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(case when jsonb_typeof(flag.value) = 'boolean' then (flag.value)::boolean end,
                  flag.fallback)
$$;

-- Midnight in identity.day_time_zone, today or `ahead` days on.
create function feedback.midnight(ahead integer)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select (date_trunc('day', now() at time zone z.zone) + make_interval(days => midnight.ahead))
         at time zone z.zone
  from (select identity.config_text('identity.day_time_zone', 'America/Chicago') as zone) z
$$;

-- A random reference, XXX-XXX, from an alphabet without 0, 1, I, L or O. The
-- caller retries on a unique violation.
create function feedback.new_reference()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  alphabet constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  -- gen_random_uuid() uses the strong random source; bytes 6 and 8 hold the
  -- version and variant bits, so they are skipped. (256 % 31 leaves a slight
  -- bias; a reference only has to be unique, not secret.)
  picks constant integer[] := array[0, 1, 2, 3, 4, 5];
  bytes bytea := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  out text := '';
  i integer;
begin
  foreach i in array picks loop
    out := out || substr(alphabet, 1 + get_byte(bytes, i) % 31, 1);
  end loop;
  return substr(out, 1, 3) || '-' || substr(out, 4, 3);
end
$$;

create function feedback.answer(s feedback.submissions, first_try boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  -- member_code is null until FB4 adds the member codes.
  select jsonb_build_object('submission_id', (answer.s).submission_id,
    'reference', (answer.s).reference, 'state', (answer.s).state,
    'first_try', answer.first_try, 'member_code', null, 'created_at', (answer.s).created_at)
$$;

-- Admitting an item ----------------------------------------------------------------------

-- `account` is the verified caller (a member), or null for a visitor, who
-- sends `device` (SHA-256 of the device ID) and `ip_hash` instead. The
-- function passes no text: the member's words never reach the database.
create function feedback.admit_feedback(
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
      return feedback.answer(existing, false);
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
      return feedback.answer(existing, true);
    end if;
  end loop;
  raise exception 'kv:forbidden';
end
$$;

-- Marks an item sent with its GitHub issue number, only while it is pending; a
-- second call changes nothing.
create function feedback.record_feedback_issue(submission uuid, issue_number integer)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if record_feedback_issue.submission is null or record_feedback_issue.issue_number is null
     or record_feedback_issue.issue_number < 1 then
    raise exception 'kv:invalid';
  end if;
  update feedback.submissions s
  set state = 'sent', issue_number = record_feedback_issue.issue_number, sent_at = now()
  where s.submission_id = record_feedback_issue.submission and s.state = 'pending';
  if not found and not exists (
       select from feedback.submissions s where s.submission_id = record_feedback_issue.submission) then
    raise exception 'kv:not_found';
  end if;
end
$$;

-- Reads ----------------------------------------------------------------------------------

-- The member's limit today: items used, crash items left (the extra allowance
-- not yet used), and the next midnight in identity.day_time_zone.
create function feedback.feedback_quota(account uuid)
returns table (daily_limit integer, used integer, crash_left integer, resets_at timestamptz)
language plpgsql
stable
set search_path = ''
as $$
declare
  lim constant integer := kernel.config_int('feedback.daily_limit', 5);
  extra constant integer := greatest(0, kernel.config_int('feedback.daily_limit_crash_extra', 2));
  n integer;
begin
  if feedback_quota.account is null then
    raise exception 'kv:unauthenticated';
  end if;
  if exists (select from identity.accounts a
             where a.account_id = feedback_quota.account and a.access_state = 'age_ineligible') then
    raise exception 'kv:forbidden';
  end if;
  select count(*)::integer into n from feedback.submissions s
  where s.account_id = feedback_quota.account and s.created_at >= feedback.midnight(0);
  return query select lim, n, least(extra, greatest(0, lim + extra - n)), feedback.midnight(1);
end
$$;

-- The switches and sizes the app shows, for visitors as well as members. Owned
-- by the migration role, so it reads kernel.config, which no API role may read;
-- it exposes these seven values and nothing else. Visitors read it through the
-- invoker function api.feedback_settings (an anon-callable security definer
-- function would break invariant definer_execute).
create view feedback.public_settings with (security_barrier = true) as
with c as (
  select coalesce(jsonb_object_agg(k.key, k.value), '{}') as v
  from kernel.config k where k.key like 'feedback.%'
)
select
  coalesce(case when jsonb_typeof(c.v -> 'feedback.enabled') = 'boolean'
             then (c.v -> 'feedback.enabled')::boolean end, true) as enabled,
  coalesce(case when jsonb_typeof(c.v -> 'feedback.visitor_enabled') = 'boolean'
             then (c.v -> 'feedback.visitor_enabled')::boolean end, true) as visitor_enabled,
  coalesce(case when jsonb_typeof(c.v -> 'feedback.attach_member_code') = 'boolean'
             then (c.v -> 'feedback.attach_member_code')::boolean end, true) as attach_member_code,
  coalesce(case when jsonb_typeof(c.v -> 'feedback.screenshots_enabled') = 'boolean'
             then (c.v -> 'feedback.screenshots_enabled')::boolean end, true) as screenshots_enabled,
  coalesce(case when jsonb_typeof(c.v -> 'feedback.max_text_chars') = 'number'
             then (c.v -> 'feedback.max_text_chars')::integer end, 2000) as max_text_chars,
  coalesce(case when jsonb_typeof(c.v -> 'feedback.max_screenshots') = 'number'
             then (c.v -> 'feedback.max_screenshots')::integer end, 3) as max_screenshots,
  coalesce(case when jsonb_typeof(c.v -> 'feedback.daily_limit_crash_extra') = 'number'
             then (c.v -> 'feedback.daily_limit_crash_extra')::integer end, 2) > 0 as crash_exception
from c;

revoke all on feedback.public_settings from public, anon, authenticated, service_role;
grant usage on schema feedback to anon, authenticated;
grant select on feedback.public_settings to anon, authenticated, service_role;

-- Only the api functions below (owned by the migration role) call these.
revoke all on function
  feedback.flag(jsonb, boolean), feedback.midnight(integer), feedback.new_reference(),
  feedback.answer(feedback.submissions, boolean),
  feedback.admit_feedback(uuid, uuid, text, text, text, text, boolean, boolean, text, uuid[]),
  feedback.record_feedback_issue(uuid, integer), feedback.feedback_quota(uuid)
from public, anon, authenticated, service_role;

-- api ------------------------------------------------------------------------------------

-- For the send-feedback Edge Function, service role only. The account comes
-- from the verified caller, never from the request body.
create function api.admit_feedback(
  key uuid, account uuid, device text, ip_hash text, kind text, area text, crash boolean,
  allow_email boolean, reply_email text, screenshots uuid[])
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select feedback.admit_feedback(admit_feedback.key, admit_feedback.account, admit_feedback.device,
    admit_feedback.ip_hash, admit_feedback.kind, admit_feedback.area, admit_feedback.crash,
    admit_feedback.allow_email, admit_feedback.reply_email, admit_feedback.screenshots)
$$;

create function api.record_feedback_issue(submission uuid, issue_number integer)
returns void
language sql
security definer
set search_path = ''
as $$
  select feedback.record_feedback_issue(record_feedback_issue.submission,
    record_feedback_issue.issue_number)
$$;

-- The caller's limit today, for the limit screen.
create function api.feedback_quota()
returns table (daily_limit integer, used integer, crash_left integer, resets_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select * from feedback.feedback_quota(auth.uid())
$$;

create function api.feedback_settings()
returns table (
  enabled boolean, visitor_enabled boolean, attach_member_code boolean,
  screenshots_enabled boolean, max_text_chars integer, max_screenshots integer,
  crash_exception boolean)
language sql
stable
set search_path = ''
as $$
  select s.enabled, s.visitor_enabled, s.attach_member_code, s.screenshots_enabled,
    s.max_text_chars, s.max_screenshots, s.crash_exception
  from feedback.public_settings s
$$;

revoke execute on function
  api.admit_feedback(uuid, uuid, text, text, text, text, boolean, boolean, text, uuid[]),
  api.record_feedback_issue(uuid, integer), api.feedback_quota(), api.feedback_settings()
from public, anon, authenticated;
grant execute on function
  api.admit_feedback(uuid, uuid, text, text, text, text, boolean, boolean, text, uuid[]),
  api.record_feedback_issue(uuid, integer)
to service_role;
grant execute on function api.feedback_quota() to authenticated;
grant execute on function api.feedback_settings() to anon, authenticated, service_role;

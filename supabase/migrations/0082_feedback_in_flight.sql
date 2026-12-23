-- 0082 Help and feedback: one issue per key under parallel sends (FB7 review).
--
-- Two sends with the same idempotency key at once could both create an issue:
-- the first is admitted and is still creating it, the second is re-admitted
-- (first_try false), finds no issue yet and creates another.
-- * feedback.submissions.attempted_at: when the item was last admitted, set on
--   insert and on every re-admission of a pending item.
-- * feedback.admit_feedback refuses a pending item admitted in the last 60
--   seconds with kv:busy, without counting an attempt; the app shows "It didn't
--   go through, try again". send-feedback starts no GitHub create later than
--   20 seconds after its request began, so the first send's create has started
--   (and its issue can be found) before the window ends. Everything else is as
--   0081 left it: same signature, global lock and member code.
--
-- Security summary: one new column, no new functions; the redefined function
-- keeps its revokes.

alter table feedback.submissions add column attempted_at timestamptz not null default now();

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
        -- Another send of this key may still be creating its issue: refuse it
        -- for 60 seconds so two sends never both create one. The function
        -- starts no create past its 20-second run budget.
        if existing.attempted_at > now() - interval '60 seconds' then
          raise exception 'kv:busy';
        end if;
        update feedback.submissions s set attempts = s.attempts + 1, attempted_at = now()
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
      -- Each one the account's own screenshot (media purpose feedback).
      if (select count(*) from media.media m
          where m.media_id = any (shots) and m.owner_account_id = admit_feedback.account
            and m.purpose = 'feedback')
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


revoke all on function
  feedback.admit_feedback(uuid, uuid, text, text, text, text, boolean, boolean, text, uuid[])
from public, anon, authenticated, service_role;

-- 0081 Help and feedback: screenshots (FB5; PRD "Help and feedback" 3.4).
--
-- A member may attach up to feedback.max_screenshots screenshots to a problem
-- or an idea. They follow the claims (0011) and posts (0074) patterns:
--   feedback (private): <account>/<media id>/full.jpg
-- * media.media gains the purpose `feedback`, always in the `feedback` bucket
--   and nowhere else. media.register_media maps the purpose to the bucket,
--   needs only full.jpg, and passes `feedback` to moderation.admit as the
--   action kind, which now knows it (no limit row), so a suspended member is
--   refused the upload as today and sends a text-only item.
-- * The owner alone reads a screenshot, from Storage and from media.media: no
--   moderator or admin read through the app. The team reads them through
--   signed links made by the owner's script (PRD 3.5).
-- * media.referrers names feedback.submissions.screenshot_media_ids, so
--   media-cleanup keeps a screenshot while an item holds it, and removes one
--   uploaded but never sent (or let go by the prune job, 0080) after
--   media.orphan_grace_hours. The unregistered-upload sweep (0075) covers the
--   bucket too. delete-account removes the account's folder before the SQL
--   purge, as for the other buckets.
-- * feedback.admit_feedback takes only the account's own screenshots (purpose
--   feedback); everything else in it is as 0080 left it.
--
-- media.orphans runs as its caller and now reads feedback.submissions, which no
-- API role may read (0079). The server lists orphans through api.media_orphans
-- (security definer), as media-cleanup does; service_role calling media.orphans
-- directly is refused (42501) rather than handed a list that leaves screenshots
-- out (0077).
--
-- Security summary: one new private bucket `feedback` (10 MiB, image/jpeg); the
-- upload policy kv_media_insert_own now covers it (own folder, members who may
-- take part); one new Storage read policy kv_feedback_select (own folder only,
-- members who may take part; no staff read); the media.media read policy
-- media_visible shows a feedback row to its owner only. No new functions; the
-- redefined ones keep their grants.

-- media --------------------------------------------------------------------------

alter table media.media drop constraint media_purpose_check;
alter table media.media add constraint media_purpose_check
  check (purpose in ('avatar', 'post', 'group', 'claim', 'feedback'));
alter table media.media drop constraint media_bucket_check;
alter table media.media add constraint media_bucket_check
  check (bucket in ('media', 'claims', 'posts', 'feedback'));
alter table media.media drop constraint media_purpose_bucket_check;
-- not valid, as in 0074: old local rows (purpose 'post' in 'media') are not rechecked.
alter table media.media add constraint media_purpose_bucket_check
  check ((bucket = 'claims') = (purpose = 'claim') and (bucket = 'posts') = (purpose = 'post')
         and (bucket = 'feedback') = (purpose = 'feedback'))
  not valid;

-- As 0011 and 0063 left it, with screenshots shown to their owner only.
alter policy media_visible on media.media
  using (
    (select identity.can_participate((select auth.uid())))
    and (
      purpose not in ('claim', 'feedback')
      or owner_account_id = (select auth.uid())
      or (purpose = 'claim'
          and ((select identity.has_role((select auth.uid()), 'moderator'))
               or (select identity.has_role((select auth.uid()), 'admin'))))
    )
  );

insert into media.referrers values ('feedback', 'submissions', 'screenshot_media_ids');

do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    return;
  end if;

  -- Older storage schemas (the bare database image) lack the limit columns.
  if exists (
    select from information_schema.columns
    where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types'
  ) then
    execute $b$
      insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('feedback', 'feedback', false, 10485760, array['image/jpeg'])
      on conflict (id) do nothing
    $b$;
  elsif exists (
    select from information_schema.columns
    where table_schema = 'storage' and table_name = 'buckets' and column_name = 'public'
  ) then
    execute $b$
      insert into storage.buckets (id, name, public) values ('feedback', 'feedback', false)
      on conflict (id) do nothing
    $b$;
  else
    execute $b$
      insert into storage.buckets (id, name) values ('feedback', 'feedback') on conflict (id) do nothing
    $b$;
  end if;

  -- Uploads: members who may take part, into their own folder only (0011, 0074).
  execute $p$
    alter policy kv_media_insert_own on storage.objects
      with check (
        bucket_id in ('media', 'claims', 'posts', 'feedback')
        and (storage.foldername(name))[1] = (select auth.uid())::text
        and (select identity.can_participate((select auth.uid())))
      )
  $p$;
  -- Reading: the owner's own folder only, while they may take part (as claims
  -- since 0063). No moderator or admin read.
  execute $p$
    create policy kv_feedback_select on storage.objects
      for select to authenticated
      using (
        bucket_id = 'feedback'
        and (select identity.can_participate((select auth.uid())))
        and (storage.foldername(name))[1] = (select auth.uid())::text
      )
  $p$;
end
$$;

-- As 0074 left it, with screenshots going to the feedback bucket at full size only.
create or replace function media.register_media(
  account uuid, media_id uuid, purpose text, width integer, height integer, bytes integer
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  bucket text := case register_media.purpose
    when 'claim' then 'claims' when 'post' then 'posts' when 'feedback' then 'feedback'
    else 'media' end;
  folder text := register_media.account::text || '/' || register_media.media_id::text;
  needed text[] := case when register_media.purpose in ('claim', 'feedback') then array['full.jpg']
                        else array['thumb.jpg', 'feed.jpg', 'full.jpg'] end;
  found_files integer;
begin
  perform identity.require_participant(register_media.account);
  perform moderation.require(moderation.admit(
    case when register_media.purpose = 'avatar' then 'profile' else register_media.purpose end));
  if register_media.purpose not in ('avatar', 'post', 'group', 'claim', 'feedback')
     or register_media.bytes is null
     or register_media.bytes > kernel.config_int('media.max_bytes', 10485760) then
    raise exception 'kv:invalid';
  end if;

  if to_regclass('storage.objects') is not null then
    execute 'select count(*) from storage.objects o
             where o.bucket_id = $1 and o.name = any($2)'
      into found_files
      using bucket, array(select folder || '/' || f from unnest(needed) f);
    if found_files < cardinality(needed) then
      raise exception 'kv:not_found';
    end if;
  end if;

  insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
  values (register_media.media_id, register_media.account, register_media.purpose, bucket,
          folder, register_media.width, register_media.height, register_media.bytes);

  perform kernel.emit('media.registered', jsonb_build_object(
    'media_id', register_media.media_id, 'purpose', register_media.purpose));
  return register_media.media_id;
exception
  when unique_violation then
    raise exception 'kv:conflict';
  when check_violation then
    raise exception 'kv:invalid';
end
$$;


-- As 0075, with the feedback bucket.
create or replace function media.unregistered_uploads(n integer default 100)
returns table (bucket text, name text)
language plpgsql
stable
set search_path = ''
as $$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  return query execute
    'select o.bucket_id::text, o.name::text from storage.objects o
     where o.bucket_id in (''media'', ''claims'', ''posts'', ''feedback'')
       and o.created_at < now() - make_interval(hours => $1)
       and o.name ~ $3
       and not exists (
         select from media.media m
         where m.bucket = o.bucket_id and m.path = substring(o.name from ''^[^/]+/[^/]+''))
     order by o.created_at, o.name limit $2'
    using kernel.config_int('media.orphan_grace_hours', 24),
          greatest(1, least(coalesce(n, 100), 500)),
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/';
end
$$;


create or replace function media.unrecognised_uploads()
returns integer
language plpgsql
stable
set search_path = ''
as $$
declare
  total integer := 0;
begin
  if to_regclass('storage.objects') is null then
    return 0;
  end if;
  execute
    'select count(*)::integer from storage.objects o
     where o.bucket_id in (''media'', ''claims'', ''posts'', ''feedback'')
       and o.created_at < now() - make_interval(hours => $1)
       and o.name !~ $2'
    into total
    using kernel.config_int('media.orphan_grace_hours', 24),
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/';
  return total;
end
$$;


-- moderation ---------------------------------------------------------------------

-- As 0052 left it, with the kind `feedback` (no limit row) for screenshot uploads.
create or replace function moderation.admit(action_kind text, body text default null)
returns moderation.admission
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  account uuid := auth.uid();
  problem text;
  suspended_until timestamptz;
  tier text;
  lim record;
  win timestamptz;
  used integer;
  hit record;
  result moderation.admission := ('allow', null, null)::moderation.admission;
begin
  if action_kind not in (
    'post', 'comment', 'reaction', 'message', 'profile', 'page', 'group', 'manage_group',
    'event', 'report', 'follow', 'join_group', 'claim', 'unfurl', 'suggestions',
    'claim_decision', 'moderate', 'feedback'
  ) then
    raise exception 'kv:invalid' using detail = 'unknown action kind ' || coalesce(action_kind, 'null');
  end if;

  if account is null then
    return ('reject', 'unauthenticated', null)::moderation.admission;
  end if;

  -- Before the access state: a suspended account hears when it ends.
  select max(s.until) into suspended_until
  from moderation.sanctions s
  where s.account_id = account
    and s.kind = 'suspension'
    and s.starts_at <= now()
    and s.until > now();
  -- Once the last suspension ends, the account stays `suspended` (so
  -- participation_problem says not_active) for up to five minutes, until
  -- moderation.end_suspensions reinstates it.
  if suspended_until is not null then
    return ('reject', 'suspended', suspended_until)::moderation.admission;
  end if;

  problem := identity.participation_problem(account);
  if problem is not null then
    return ('reject', problem, null)::moderation.admission;
  end if;

  tier := moderation.trust_tier(account);
  select * into lim from moderation.limit_for(action_kind, tier);
  if found then
    win := to_timestamp(
      floor(extract(epoch from now()) / lim.period_seconds) * lim.period_seconds);
    select c.count into used
    from moderation.rate_counters c
    where c.account_id = account and c.action_kind = admit.action_kind
      and c.window_start = win and c.period_seconds = lim.period_seconds;
    if coalesce(used, 0) >= lim.max_count then
      return ('reject', 'rate_limited', win + make_interval(secs => lim.period_seconds))
        ::moderation.admission;
    end if;
  end if;

  if body is not null then
    select * into hit from moderation.filter_match(body);
    if found and hit.list = 'block' then
      return ('reject', 'blocked_term', null)::moderation.admission;
    elsif found then
      result := ('hold', 'held_term', null)::moderation.admission;
    end if;
  end if;

  if result.decision = 'allow' and tier = 'low' and action_kind in ('post', 'comment') then
    result := ('hold', 'held_for_review', null)::moderation.admission;
  end if;

  -- Count the write. It rolls back with the write if the write fails.
  if lim.max_count is not null then
    insert into moderation.rate_counters as c
      (account_id, action_kind, window_start, period_seconds, count)
    values (account, admit.action_kind, win, lim.period_seconds, 1)
    on conflict on constraint rate_counters_pkey
    do update set count = c.count + 1;
  end if;

  return result;
end
$$;


-- feedback -----------------------------------------------------------------------

-- As 0080 left it, with each screenshot the account's own media of purpose feedback.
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

-- 0090 photo limit: photos count against a daily limit of their own.
--
-- register_media asked moderation.admit for the kind of thing the photo was for, so each
-- photo used up one post (or claim, group or profile change) of the day. A post with four
-- photos counted as five: a new account, which may post 10 times a day, was refused during
-- its third such post. A page claim with three photos was always refused for a new account
-- (3 claims a day), and one with any photo after a warning (1 a day).
--
-- Now they count as `photo`. The limits leave room for every post and claim of the day with
-- all its photos (content.max_photos and actors.claim_max_photos, 4 each), plus some for
-- profile and group photos and retries; raise them together. Feedback screenshots keep the
-- kind `feedback`, whose daily limit is on the items sent.

insert into kernel.config (key, value) values
  ('moderation.limit_photo_new', '{"count": 60, "period_seconds": 86400}'),
  ('moderation.limit_photo_standard', '{"count": 250, "period_seconds": 86400}'),
  ('moderation.limit_photo_low', '{"count": 30, "period_seconds": 86400}')
on conflict (key) do nothing;

-- As 0081 left it, with the kind `photo`.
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
    'claim_decision', 'moderate', 'feedback', 'photo'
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

-- As 0088 left it, admitted as `photo`.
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
                        else array['thumb.jpg', 'feed.jpg'] end;
  found_files integer;
begin
  perform identity.require_participant(register_media.account);
  perform moderation.require(moderation.admit(
    case when register_media.purpose = 'feedback' then 'feedback' else 'photo' end));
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

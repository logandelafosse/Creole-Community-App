-- 0163 feed schedule: the minute's tick (kv-sources-sync, 0043) also reads sources.feeds.
--
-- * A tick claims at most two due feeds, so a publisher's feeds never land together. A claim
--   sets feed_state.last_run_at before the call goes out, so ticks that overlap don't double.
-- * A feed is due interval_minutes after its last run. From the second failure in a row the
--   wait doubles, up to sources.feed_backoff_max_minutes.
-- * Health: sources.sync_state has one row per source, and ops.run_check reads it as before.
--   For a source with feeds it says the worst of its active ones: the oldest last_ok_at, and the
--   path and code of one that fails. A feed never read counts from when it was switched on
--   (feed_state.active_since) and has the code not_read_yet, so it warns at once and fails after
--   as long as any other. With no active feed the row is empty, which warns: not broken, and
--   not healthy either.
-- * Jou Jordi's 16 feeds, all paused. A person switches each one on
--   (docs/runbook/news-feeds.md).
-- * The cap of Everyone counts only posts a timeline may show, so a first load, which announces
--   nothing, doesn't use up the day's places.
--
-- Security summary: no new table, policy or member call. Every function is for the service role
-- only, but for the trigger function, which nobody calls. feed.everyone reads the same posts and
-- can only show more of what content.visible_to allows.

insert into kernel.config (key, value) values ('sources.feed_backoff_max_minutes', '120')
on conflict (key) do nothing;
update kernel.config set value = '60' where key = 'sources.sync_interval_minutes';

-- Due feeds -----------------------------------------------------------------------------------

-- What the tick posts to sync-sources for one feed. Its first load reads the older pages too.
create function sources.feed_request(feed_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('feed_id', f.feed_id, 'feed_url', f.feed_url, 'adapter', f.adapter,
    'etag', st.etag, 'last_modified', st.last_modified, 'follow_older', st.backfilled_at is null,
    'timeout_ms', kernel.config_int('sources.fetch_timeout_ms', 15000),
    'max_bytes', kernel.config_int('sources.feed_max_bytes', 2000000))
  from sources.feeds f
  join sources.feed_state st on st.feed_id = f.feed_id
  where f.feed_id = feed_request.feed_id
$$;

-- Active feeds whose run is due, the longest wait first. 30 seconds early, as due_sources.
-- Not those of a page that is switched off: record_feed_sync refuses their reads. They still
-- count in roll_up_feeds, so the source fails once they are old.
create function sources.due_feeds("limit" integer default 2)
returns table (feed_id uuid, last_run_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select f.feed_id, st.last_run_at
  from sources.feeds f
  join sources.feed_state st on st.feed_id = f.feed_id
  join sources.sources s on s.source_key = f.source_key
  join actors.actors a on a.actor_id = s.page_actor_id and a.status = 'active'
  where f.state = 'active'
    and (st.last_run_at is null
         or st.last_run_at <= now() + interval '30 seconds' - make_interval(mins => greatest(
              f.interval_minutes,
              least(f.interval_minutes << least(greatest(st.failures - 1, 0), 14),
                    kernel.config_int('sources.feed_backoff_max_minutes', 120)))))
  order by st.last_run_at nulls first, f."position", f.feed_id
  limit due_feeds."limit"
$$;

-- Marks the due feeds as run and returns what to post. A tick that overlaps this one waits for
-- the row, finds it changed and leaves it. The answer to a first load, which reads up to six
-- pages, may take the 150 seconds a function has.
create function sources.claim_feeds("limit" integer default 2)
returns table (request jsonb, timeout_ms integer)
language sql
set search_path = ''
as $$
  with claimed as (
    update sources.feed_state st
    set last_run_at = now()
    from sources.due_feeds(claim_feeds."limit") d
    where st.feed_id = d.feed_id and st.last_run_at is not distinct from d.last_run_at
    returning st.feed_id, st.backfilled_at)
  select sources.feed_request(c.feed_id),
    case when c.backfilled_at is null then 150000 else 60000 end
  from claimed c
$$;

-- As in 0043, then the due feeds.
create or replace function sources.sync_tick()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  base_url text;
  secret text;
  due record;
  n integer := 0;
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

  for due in select * from sources.due_sources() loop
    insert into sources.sync_state (source_key) values (due.source_key)
    on conflict (source_key) do nothing;
    -- Claim the run; a tick that overlaps this one finds it taken.
    update sources.sync_state st set last_run_at = now()
    where st.source_key = due.source_key
      and st.last_run_at is not distinct from due.last_run_at;
    if not found then
      continue;
    end if;
    perform net.http_post(
      url := rtrim(base_url, '/') || '/sync-sources',
      body := sources.sync_request(due.source_key),
      headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
      timeout_milliseconds := 60000
    );
    n := n + 1;
  end loop;

  for due in select * from sources.claim_feeds() loop
    perform net.http_post(
      url := rtrim(base_url, '/') || '/sync-sources',
      body := due.request,
      headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
      timeout_milliseconds := due.timeout_ms
    );
    n := n + 1;
  end loop;
  return n;
end
$$;

-- Health --------------------------------------------------------------------------------------

-- When the feed was last switched on: the age of one that has had no good read since.
alter table sources.feed_state add column active_since timestamptz not null default now();

-- Rewrites a source's sync_state from its active feeds. A source without one that still has a
-- feed_url in its config keeps the row of its own sync.
create function sources.roll_up_feeds(source_key text)
returns void
language sql
set search_path = ''
as $$
  insert into sources.sync_state as ss (source_key, last_run_at, last_ok_at, last_error)
  select s.source_key, r.last_run_at, r.last_ok_at, r.last_error
  from sources.sources s
  cross join lateral (
    select count(*) as active,
      max(st.last_run_at) as last_run_at,
      min(coalesce(st.last_ok_at, st.active_since)) as last_ok_at,
      (array_agg(left(substring(f.feed_url from '^https://[^/?#]+/*([^?#]*)') || ' '
                      || coalesce(st.last_error, 'not_read_yet'), 2000)
                 order by st.last_error is null, coalesce(st.last_ok_at, st.active_since),
                          f."position")
       filter (where st.last_error is not null or st.last_ok_at is null))[1] as last_error
    from sources.feeds f
    left join sources.feed_state st on st.feed_id = f.feed_id
    where f.source_key = s.source_key and f.state = 'active') r
  where s.source_key = roll_up_feeds.source_key and (r.active > 0 or not s.config ? 'feed_url')
  on conflict (source_key) do update
  set last_run_at = excluded.last_run_at, last_ok_at = excluded.last_ok_at,
      last_error = excluded.last_error
$$;

create function sources.on_feed_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_table_name = 'feeds' then
    perform sources.roll_up_feeds(coalesce(new.source_key, old.source_key));
  else
    perform sources.roll_up_feeds(f.source_key) from sources.feeds f where f.feed_id = new.feed_id;
  end if;
  return null;
end
$$;
create trigger roll_up_feeds after insert or delete or update of state on sources.feeds
for each row execute function sources.on_feed_change();
-- Not on last_run_at: a claim holds several feeds, and must not wait for a source's row too.
create trigger roll_up_feeds after update of last_ok_at, last_error on sources.feed_state
for each row execute function sources.on_feed_change();

-- As in 0162, its refusal while old articles are left included. A feed switched on is due at once
-- and starts a new record, so the time it was off doesn't count as failing.
create or replace function sources.switch_feed(feed_id uuid, state text)
returns void
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  source text;
  was text;
begin
  -- The source's row first, as record_feed_sync and ingest_articles.
  select s.source_key into source from sources.sources s
  where s.source_key = (
    select f.source_key from sources.feeds f where f.feed_id = switch_feed.feed_id)
  for no key update;
  if not found then
    raise exception 'kv:not_found';
  end if;
  if switch_feed.state = 'active' and exists (
    select from sources.articles a where a.source_key = source and a.pair_key is null
  ) then
    raise exception 'kv:has_old_articles';
  end if;
  select f.state into was from sources.feeds f where f.feed_id = switch_feed.feed_id;
  update sources.feeds f set state = switch_feed.state
  where f.feed_id = switch_feed.feed_id;
  if was = 'paused' and switch_feed.state = 'active' then
    update sources.feed_state st
    set last_run_at = null, last_ok_at = null, last_error = null, failures = 0,
        active_since = now()
    where st.feed_id = switch_feed.feed_id;
  end if;
exception
  when check_violation or not_null_violation then
    raise exception 'kv:invalid';
end
$$;

-- Withdraws a story by hand, as two reads that lack it would (0162): for a feed's only or oldest
-- item, which never counts as gone. A read that has it again brings it back.
create function sources.withdraw_story(article_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  story sources.articles;
begin
  perform from sources.sources s
  where s.source_key = (
    select a.source_key from sources.articles a where a.article_id = withdraw_story.article_id)
  for no key update;
  select * into story from sources.articles a where a.article_id = withdraw_story.article_id;
  if not found then
    raise exception 'kv:not_found';
  elsif story.withdrawn_at is not null then
    return;
  end if;
  update sources.article_versions v set missed_reads = 2, gone_at = coalesce(v.gone_at, now())
  where v.article_id = story.article_id;
  update sources.articles a
  set withdrawn_at = now(),
      withdrawn_in_feed = content.switch_subject_in_feed(
        s.page_actor_id, 'article', a.article_id, false)
  from sources.sources s
  where a.article_id = story.article_id and s.source_key = a.source_key;
  perform kernel.emit('article.withdrawn', jsonb_build_object('article_id', story.article_id));
end
$$;

revoke execute on function
  sources.feed_request(uuid), sources.due_feeds(integer), sources.claim_feeds(integer),
  sources.roll_up_feeds(text), sources.on_feed_change(), sources.withdraw_story(uuid)
from public, anon, authenticated;
grant execute on function
  sources.feed_request(uuid), sources.due_feeds(integer), sources.claim_feeds(integer),
  sources.roll_up_feeds(text), sources.withdraw_story(uuid)
to service_role;

-- Jou Jordi -------------------------------------------------------------------------------------

-- The placeholder addresses of 0043 and 0050, with their errors. A real address stays.
update sources.sync_state st
set last_run_at = null, last_error = null
from sources.sources s
where st.source_key = s.source_key and s.source_key = 'jou_jordi'
  and s.config ->> 'feed_url' like 'https://example.com/%';
update sources.sync_state st
set events_error = null
from sources.sources s
where st.source_key = s.source_key and s.source_key = 'jou_jordi'
  and s.config ->> 'events_url' like 'https://example.com/%';
update sources.sources set config = config - 'feed_url'
where source_key = 'jou_jordi' and config ->> 'feed_url' like 'https://example.com/%';
update sources.sources set config = config - 'events_url'
where source_key = 'jou_jordi' and config ->> 'events_url' like 'https://example.com/%';

-- The section names are the publisher's data, as its site shows them in each language.
select sources.register_feed('jou_jordi',
  'https://joujordi.org/' || x.path || case l.lang when 'lou' then '-kr' else '-en' end
    || '?format=RSS',
  l.lang, x.code, case l.lang when 'lou' then x.name_kr else x.name_en end, 'jou_jordi',
  x.code <> 'podcast', x.nr * 2 - case l.lang when 'lou' then 1 else 0 end)
from (values
  (1, 'lapolitik', 'news', 'Nouvèl', 'News'),
  (2, 'komminik', 'press', 'Komminiké', 'Opinion'),
  (3, 'rst', 'recipe', 'Résèt', 'Recipes'),
  (4, 'lamizikpartou', 'music', 'Lamizik Partou', 'Music Everywhere'),
  (5, 'laboushdou-1', 'reviews', 'Laboush Dou', 'Soapbox'),
  (6, 'podkast', 'podcast', 'Podkast', 'Podcast'),
  (7, 'litrati', 'literature', 'Litérati', 'Literature'),
  (8, 'zvnmen', 'notices', 'Zévénmen', 'Events')
) x (nr, path, code, name_kr, name_en)
cross join unnest(array['lou', 'en']) l (lang);

-- The source cap -------------------------------------------------------------------------------

-- As in 0054, plus q.in_feed.
create or replace function feed.everyone(before_at timestamptz, before_id uuid, n integer, cap integer)
returns table (post_id uuid, created_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select p.post_id, p.created_at
  from content.posts_visible p
  where p.state = 'published' and p.in_feed
    and (p.created_at, p.post_id) < (everyone.before_at, everyone.before_id)
    and (p.group_id is null or groups.is_public(p.group_id))
    -- The source cap (0: none): fewer than `cap` earlier articles by this page that UTC day,
    -- of those a timeline may show.
    and (everyone.cap = 0
         or p.subject_type is distinct from 'article'
         or (select count(*) from (
               select from content.posts_visible q
               where q.author_actor_id = p.author_actor_id
                 and q.subject_type = 'article' and q.state = 'published' and q.in_feed
                 and q.created_at >= date_trunc('day', p.created_at, 'UTC')
                 and (q.created_at, q.post_id) < (p.created_at, p.post_id)
               limit everyone.cap) earlier) < everyone.cap)
  order by p.created_at desc, p.post_id desc
  limit everyone.n
$$;

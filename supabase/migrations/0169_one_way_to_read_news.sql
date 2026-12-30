-- 0169 one way to read news: takes out what read a source's single feed_url, now that every feed is
-- a row of sources.feeds (0162, 0163) and no source has a feed_url.
--
-- * Dropped: api.sync_source, sources.record_sync, sources.ingest_articles, sources.due_sources
--   and sources.sync_request. sources.feeds holds the section names and languages, so sections,
--   languages and feed_url leave the config.
-- * Every article comes from a feed, so pair_key and language can't be null any more, and
--   sources.switch_feed no longer looks for older articles. This file fails, and changes nothing,
--   on a database that still has one.
-- * api.list_article_sections keeps its columns. name is the first feed's: a name in the config
--   went before it.
-- * A source's events_url could only be read together with a feed_url. sources.claim_events now
--   gives it a run of its own, every sources.sync_interval_minutes. No source has one yet.
-- * Feeds with a headline stored before HTML's names were decoded are read in full once more, so
--   that the stray &nbsp; goes. As any first load, that read puts nothing in a timeline.
--
-- Security summary: no new table, policy or member call. What stays keeps its arguments and
-- rights; the new function is for the service role only.

drop function api.sync_source(text, jsonb, text);
drop function sources.record_sync(text, jsonb, text);
drop function sources.ingest_articles(text, jsonb);
drop function sources.due_sources();
drop function sources.sync_request(text);

update sources.sources set config = config - array['feed_url', 'sections', 'languages']
where config ?| array['feed_url', 'sections', 'languages'];

alter table sources.articles
  alter column pair_key set not null,
  alter column language set not null;

update sources.feed_state st set etag = null, last_modified = null, backfilled_at = null
where exists (
  select from sources.article_versions v
  where v.feed_id = st.feed_id and v.headline like '%&nbsp;%');

-- Events --------------------------------------------------------------------------------------

alter table sources.sync_state add column events_run_at timestamptz;

-- Marks the events feeds that are due as run and returns what to post for each. 30 seconds
-- early, as due_feeds. A row that another tick or a read of the source's feeds holds is left for
-- the next minute.
create function sources.claim_events()
returns setof jsonb
language sql
set search_path = ''
as $$
  insert into sources.sync_state (source_key)
  select s.source_key from sources.sources s
  where s.config ->> 'events_url' is not null
    -- "on conflict" alone waits for whoever is changing the row.
    and not exists (select from sources.sync_state st where st.source_key = s.source_key)
  on conflict (source_key) do nothing;

  update sources.sync_state st
  set events_run_at = now()
  from (
    select s.source_key, s.config
    from sources.sources s
    join sources.sync_state d on d.source_key = s.source_key
    where s.config ->> 'events_url' is not null
      and (d.events_run_at is null
           or d.events_run_at <= now() + interval '30 seconds' - make_interval(
                mins => greatest(1, kernel.config_int('sources.sync_interval_minutes', 60))))
    for update of d skip locked) due
  where st.source_key = due.source_key
  returning jsonb_strip_nulls(jsonb_build_object('source_key', due.source_key,
    'events_url', due.config ->> 'events_url',
    'events_time_zone', due.config ->> 'events_time_zone',
    'timeout_ms', kernel.config_int('sources.fetch_timeout_ms', 15000),
    'max_bytes', kernel.config_int('sources.feed_max_bytes', 2000000)))
$$;

revoke execute on function sources.claim_events() from public, anon, authenticated;
grant execute on function sources.claim_events() to service_role;

-- As in 0163, with the events feeds in place of the sources that had a feed_url.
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

  -- The feeds first: claim_events waits for no row, so those held here can't deadlock with a read.
  for due in
    select f.request, f.timeout_ms from sources.claim_feeds() f
    union all
    select e.request, 60000 from sources.claim_events() e (request)
  loop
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

-- Feeds --------------------------------------------------------------------------------------

-- As in 0163, for every source.
create or replace function sources.roll_up_feeds(source_key text)
returns void
language sql
set search_path = ''
as $$
  insert into sources.sync_state as ss (source_key, last_run_at, last_ok_at, last_error)
  select s.source_key, r.last_run_at, r.last_ok_at, r.last_error
  from sources.sources s
  cross join lateral (
    select max(st.last_run_at) as last_run_at,
      min(coalesce(st.last_ok_at, st.active_since)) as last_ok_at,
      (array_agg(left(substring(f.feed_url from '^https://[^/?#]+/*([^?#]*)') || ' '
                      || coalesce(st.last_error, 'not_read_yet'), 2000)
                 order by st.last_error is null, coalesce(st.last_ok_at, st.active_since),
                          f."position")
       filter (where st.last_error is not null or st.last_ok_at is null))[1] as last_error
    from sources.feeds f
    left join sources.feed_state st on st.feed_id = f.feed_id
    where f.source_key = s.source_key and f.state = 'active') r
  where s.source_key = roll_up_feeds.source_key
  on conflict (source_key) do update
  set last_run_at = excluded.last_run_at, last_ok_at = excluded.last_ok_at,
      last_error = excluded.last_error
$$;

-- As in 0163, without its refusal while old articles are left.
create or replace function sources.switch_feed(feed_id uuid, state text)
returns void
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  was text;
begin
  -- The source's row first, as record_feed_sync.
  perform from sources.sources s
  where s.source_key = (
    select f.source_key from sources.feeds f where f.feed_id = switch_feed.feed_id)
  for no key update;
  if not found then
    raise exception 'kv:not_found';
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

-- As in 0165, with the names of sources.feeds only.
create or replace function api.list_article_sections()
returns table (section_code text, name text, names jsonb, "position" integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform identity.require_participant(auth.uid());
  return query
  with named as (
    select s.source_key, s.created_at, f.section_code as code,
      (array_agg(f.section_name order by f."position", f.section_name))[1] as name,
      jsonb_object_agg(f.language, f.section_name) as names,
      min(f."position") as "position"
    from sources.sources s
    join actors.actors a on a.actor_id = s.page_actor_id and a.status = 'active'
    join sources.feeds f on f.source_key = s.source_key
    group by s.source_key, s.created_at, f.section_code
  ), live as (
    select distinct on (n.code) n.*
    from named n
    -- The newest story it can read, not "exists", which drops the order and so reads every post.
    where (
      select true from sources.articles a
      join content.posts_visible p on p.post_id = a.post_id
      where a.source_key = n.source_key and a.section = n.code and a.withdrawn_at is null
      order by a.published_at desc, a.article_id desc
      limit 1)
    order by n.code, n.created_at, n.source_key
  )
  select l.code, l.name, l.names, l."position" from live l
  order by l."position", l.code;
end
$$;

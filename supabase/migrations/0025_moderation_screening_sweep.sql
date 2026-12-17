-- 0025 the screening backlog (K49).
--
-- A screening event that keeps failing is parked after
-- kernel.dispatch_max_attempts (about an hour), and nothing written while the
-- provider key is unset is screened when it is set. The screen-content
-- function's sweep reconciles both: cron calls it with the cron secret, and
-- it re-screens api.screening_backlog through the same path as an event.
--
--   api.screening_backlog(older_than_minutes, n)  posts and comments still
--       pending or in error, older than the wait (default
--       moderation.screening_sweep_after_minutes, past the dispatcher's own
--       retries), at most n (default moderation.screening_sweep_batch), the
--       longest untried first: by the last attempt (screenings.screened_at,
--       which a repeated error refreshes) or the last write, whichever is
--       later. Items that keep failing go to the back, so they never hold
--       back newer ones.
--       Deleted and skipped content is left out. Word-filter holds are listed:
--       they are screened like any other text, and a pass never releases them.
--   api.screening_timeout_ms()  the provider time limit (1 to 20 seconds), so
--       the dispatcher can wait a little longer than screen-content does.

insert into kernel.config (key, value) values
  ('moderation.screening_sweep_after_minutes', '120'),
  ('moderation.screening_sweep_batch', '50')
on conflict (key) do nothing;

create index posts_screening_backlog on content.posts (coalesce(edited_at, created_at))
  where screening_state in ('pending', 'error') and state <> 'deleted';
create index comments_screening_backlog on content.comments (created_at)
  where screening_state in ('pending', 'error') and state <> 'deleted';

create function content.screening_backlog(older_than interval, n integer)
returns table (subject_type text, subject_id uuid)
language sql
stable
set search_path = ''
as $$
  select x.subject_type, x.subject_id from (
    select 'post'::text as subject_type, p.post_id as subject_id,
           coalesce(p.edited_at, p.created_at) as written_at
    from content.posts p
    where p.screening_state in ('pending', 'error') and p.state <> 'deleted'
      and coalesce(p.edited_at, p.created_at) <= now() - screening_backlog.older_than
    union all
    select 'comment', c.comment_id, c.created_at
    from content.comments c
    where c.screening_state in ('pending', 'error') and c.state <> 'deleted'
      and c.created_at <= now() - screening_backlog.older_than
  ) x
  left join moderation.screenings s
    on s.subject_type = x.subject_type and s.subject_id = x.subject_id
  order by greatest(s.screened_at, x.written_at), x.subject_id
  limit screening_backlog.n
$$;

revoke execute on function content.screening_backlog(interval, integer)
  from public, anon, authenticated;
grant execute on function content.screening_backlog(interval, integer) to service_role;

-- Calls screen-content's sweep with the cron secret, like kernel.dispatch_tick.
-- Does nothing until kv_functions_url and kv_cron_secret are in Vault. A sweep
-- may run about two minutes, so the request waits that long.
create function moderation.screening_sweep_tick()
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
    url := rtrim(base_url, '/') || '/screen-content',
    body := '{"sweep": true}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
    timeout_milliseconds := 120000
  );
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-screening-sweep', '*/15 * * * *',
      'select moderation.screening_sweep_tick()');
  end if;
end
$$;

revoke execute on function moderation.screening_sweep_tick() from public, anon, authenticated;
grant execute on function moderation.screening_sweep_tick() to service_role;

-- api (server only) ---------------------------------------------------------------------

create function api.screening_backlog(older_than_minutes integer default null, n integer default null)
returns table (subject_type text, subject_id uuid)
language sql
security definer
set search_path = ''
as $$
  select * from content.screening_backlog(
    make_interval(mins => greatest(0, coalesce(screening_backlog.older_than_minutes,
      kernel.config_int('moderation.screening_sweep_after_minutes', 120)))),
    greatest(1, least(500, coalesce(screening_backlog.n,
      kernel.config_int('moderation.screening_sweep_batch', 50)))))
$$;

create function api.screening_timeout_ms()
returns integer
language sql
security definer
set search_path = ''
as $$
  select moderation.screening_timeout_ms()
$$;

revoke execute on function api.screening_backlog(integer, integer), api.screening_timeout_ms()
  from public, anon, authenticated;
grant execute on function api.screening_backlog(integer, integer), api.screening_timeout_ms()
  to service_role;

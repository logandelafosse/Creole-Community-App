-- K23: outbox dispatcher support.
--
-- The dispatch-events Edge Function runs each minute. It claims undelivered
-- events (a lease, so two runs never hold the same row), calls the routes for
-- each event type, then marks rows delivered or failed. Failed rows retry with
-- backoff; after the attempt limit a row is parked. kernel.job_runs records
-- each run. Everything here is service-role only; the function reaches it
-- through thin api wrappers because PostgREST exposes only the api schema.

-- Outbox columns -------------------------------------------------------------

alter table kernel.domain_events
  add column next_attempt_at timestamptz not null default now(),
  add column locked_until timestamptz,
  add column parked_at timestamptz;

create index domain_events_claimable on kernel.domain_events (next_attempt_at, id)
  where delivered_at is null and parked_at is null;

-- Defaults (owned by kernel; change in kernel.config, not in code) -----------

insert into kernel.config (key, value) values
  ('kernel.dispatch_batch', '100'),
  ('kernel.dispatch_max_attempts', '8'),
  ('kernel.dispatch_backoff_seconds', '30'),
  ('kernel.dispatch_lease_seconds', '300')
on conflict (key) do nothing;

create function kernel.config_int(key text, fallback integer)
returns integer
language sql
stable
set search_path = ''
as $$
  select coalesce(
    case when jsonb_typeof(kernel.config(config_int.key)) = 'number'
      then (kernel.config(config_int.key))::integer end,
    config_int.fallback
  )
$$;

-- Job runs ---------------------------------------------------------------------

create table kernel.job_runs (
  id bigint generated always as identity primary key,
  job text not null check (job ~ '^[a-z][a-z0-9_-]*$'),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running', 'ok', 'failed')),
  stats jsonb not null default '{}'::jsonb check (jsonb_typeof(stats) = 'object'),
  error text check (char_length(error) <= 500)
);
create index job_runs_job_started on kernel.job_runs (job, started_at desc);
alter table kernel.job_runs enable row level security;

create function kernel.start_job(job text)
returns bigint
language sql
set search_path = ''
as $$
  insert into kernel.job_runs (job) values (start_job.job) returning id
$$;

create function kernel.finish_job(run_id bigint, status text, stats jsonb default '{}'::jsonb, error text default null)
returns void
language sql
set search_path = ''
as $$
  update kernel.job_runs r
  set finished_at = now(),
      status = finish_job.status,
      stats = coalesce(finish_job.stats, '{}'::jsonb),
      error = left(finish_job.error, 500)
  where r.id = finish_job.run_id and r.finished_at is null
$$;

-- Claim, deliver, fail ------------------------------------------------------------

-- Claims up to n rows in id order and leases them. Rows another run holds are
-- skipped (for update skip locked), and a leased row stays out of later claims
-- until its lease ends, so two runs never get the same row.
create function kernel.claim_events(n integer default null)
returns table (id bigint, event_type text, payload jsonb, attempts integer, created_at timestamptz)
language sql
set search_path = ''
as $$
  with picked as (
    select e.id
    from kernel.domain_events e
    where e.delivered_at is null
      and e.parked_at is null
      and e.next_attempt_at <= now()
      and (e.locked_until is null or e.locked_until < now())
    order by e.id
    limit greatest(1, least(1000, coalesce(n, kernel.config_int('kernel.dispatch_batch', 100))))
    for update skip locked
  )
  update kernel.domain_events e
  set locked_until = now() + make_interval(secs => kernel.config_int('kernel.dispatch_lease_seconds', 300)),
      attempts = e.attempts + 1
  from picked
  where e.id = picked.id
  returning e.id, e.event_type, e.payload, e.attempts, e.created_at
$$;

create function kernel.mark_delivered(ids bigint[])
returns integer
language sql
set search_path = ''
as $$
  with done as (
    update kernel.domain_events e
    set delivered_at = now(), locked_until = null, last_error = null
    where e.id = any(mark_delivered.ids) and e.delivered_at is null
    returning 1
  )
  select count(*)::integer from done
$$;

-- Records a failed delivery. Returns 'retry' (next attempt after backoff:
-- base * 2^(attempts-1) seconds, at most one hour) or 'parked' when the row has
-- used its attempts. Returns null when the row is unknown or already delivered.
create function kernel.mark_failed(event_id bigint, error text)
returns text
language sql
set search_path = ''
as $$
  update kernel.domain_events e
  set locked_until = null,
      last_error = left(mark_failed.error, 500),
      parked_at = case
        when e.attempts >= kernel.config_int('kernel.dispatch_max_attempts', 8) then now() end,
      next_attempt_at = now() + make_interval(secs => least(
        3600,
        kernel.config_int('kernel.dispatch_backoff_seconds', 30)
          * power(2, greatest(e.attempts - 1, 0))
      ))
  where e.id = mark_failed.event_id and e.delivered_at is null and e.parked_at is null
  returning case when e.parked_at is null then 'retry' else 'parked' end
$$;

-- Outbox health in one query: age of the oldest undelivered row, rows waiting,
-- and rows parked. Used by the outbox-lag alert (K106).
create function kernel.outbox_status()
returns table (oldest_pending_at timestamptz, lag_seconds integer, pending bigint, parked bigint)
language sql
stable
set search_path = ''
as $$
  select
    min(e.created_at) filter (where e.parked_at is null),
    coalesce(extract(epoch from now() - min(e.created_at) filter (where e.parked_at is null))::integer, 0),
    count(*) filter (where e.parked_at is null),
    count(*) filter (where e.parked_at is not null)
  from kernel.domain_events e
  where e.delivered_at is null
$$;

-- Cron --------------------------------------------------------------------------

-- Calls the dispatch-events function with the cron secret. Both values come from
-- Supabase Vault (kv_functions_url, kv_cron_secret). Until they are stored the
-- tick does nothing, so local databases and new projects stay quiet.
create function kernel.dispatch_tick()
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
    url := rtrim(base_url, '/') || '/dispatch-events',
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
    timeout_milliseconds := 5000
  );
end
$$;

do $$
begin
  -- cron.schedule is overloaded, so look it up in pg_proc rather than to_regproc.
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-dispatch-events', '* * * * *', 'select kernel.dispatch_tick()');
  end if;
end
$$;

-- Privileges --------------------------------------------------------------------

revoke all on kernel.job_runs from public, anon, authenticated;
grant select, insert, update, delete on kernel.job_runs to service_role;
grant usage on all sequences in schema kernel to service_role;
revoke execute on all functions in schema kernel from public, anon, authenticated;
grant execute on all functions in schema kernel to service_role;

-- api wrappers (service role only) ------------------------------------------------

create function api.outbox_claim(n integer default null)
returns table (id bigint, event_type text, payload jsonb, attempts integer, created_at timestamptz)
language sql
set search_path = ''
as $$ select * from kernel.claim_events(outbox_claim.n) $$;

create function api.outbox_delivered(ids bigint[])
returns integer
language sql
set search_path = ''
as $$ select kernel.mark_delivered(outbox_delivered.ids) $$;

create function api.outbox_failed(event_id bigint, error text)
returns text
language sql
set search_path = ''
as $$ select kernel.mark_failed(outbox_failed.event_id, outbox_failed.error) $$;

create function api.outbox_status()
returns table (oldest_pending_at timestamptz, lag_seconds integer, pending bigint, parked bigint)
language sql
stable
set search_path = ''
as $$ select * from kernel.outbox_status() $$;

create function api.job_start(job text)
returns bigint
language sql
set search_path = ''
as $$ select kernel.start_job(job_start.job) $$;

create function api.job_finish(run_id bigint, status text, stats jsonb default '{}'::jsonb, error text default null)
returns void
language sql
set search_path = ''
as $$ select kernel.finish_job(job_finish.run_id, job_finish.status, job_finish.stats, job_finish.error) $$;

revoke execute on function
  api.outbox_claim(integer),
  api.outbox_delivered(bigint[]),
  api.outbox_failed(bigint, text),
  api.outbox_status(),
  api.job_start(text),
  api.job_finish(bigint, text, jsonb, text)
from public, anon, authenticated;
grant execute on function
  api.outbox_claim(integer),
  api.outbox_delivered(bigint[]),
  api.outbox_failed(bigint, text),
  api.outbox_status(),
  api.job_start(text),
  api.job_finish(bigint, text, jsonb, text)
to service_role;

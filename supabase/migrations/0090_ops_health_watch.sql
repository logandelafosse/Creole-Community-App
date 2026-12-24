-- 0090 ops: health alerts reach a person (monitoring plan v2, M6, and the health
-- endpoint of M7; sections 2.2 F0, 3.6 and 4.4).
--
-- Each 5 minutes cron calls the health-watch function. It asks api.health_alerts() what to
-- send, sends it (ntfy to the phone, Sentry by mail), then api.mark_alerts() records what
-- went out. ops.alerts holds one row per check that is failing and has been reported, so a
-- check is reported when it starts to fail, again after ops.alert_repeat_page_hours (4) or
-- ops.alert_repeat_ticket_hours (24) while it still fails, and once when it passes again.
--   opened    a failing check with no row, or one that was a ticket and is now a page
--   still     a failing check last reported longer ago than its level's repeat time
--   resolved  a reported check that passes again (or is no longer watched)
-- A warning sends nothing: it either clears or becomes a failure within hours, and
-- api.health_checks() shows it meanwhile. A warning doesn't close an alert either, so a
-- check hovering at its threshold is reported once.
-- An alert that could not be sent is not marked, so the next run tries again.
--
-- api.health_pulse() is what the public health function shows: whether health-watch itself
-- still runs. Nothing inside the project can report that it has stopped, so an outside
-- check reads it (and Sentry's cron monitor expects a check-in from every run).

insert into kernel.config (key, value) values
  ('ops.alert_repeat_page_hours', '4'),
  ('ops.alert_repeat_ticket_hours', '24')
on conflict (key) do nothing;

insert into ops.expectations
  (key, kind, subject, cron_job, watched, warn_after, fail_after, fail_count, level, owner, runbook)
values
  ('job_health_watch', 'job', 'health-watch', 'kv-health-watch', true,
   '15 minutes', '30 minutes', 3, 'ticket', 'logan', 'docs/runbook/alerts.md');

create table ops.alerts (
  check_key text primary key references ops.expectations (key) on delete cascade,
  level text not null check (level in ('page', 'ticket')),
  opened_at timestamptz not null,
  sent_at timestamptz not null default now()
);
alter table ops.alerts enable row level security;
revoke all on ops.alerts from public, anon, authenticated;
grant select on ops.alerts to service_role;

-- What to send now, pages first. Counts and codes only, like ops.health_checks().
create function ops.health_alerts()
returns table (
  check_key text, change text, level text, detail text, observed bigint, items bigint,
  runbook text, opened_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select c.check_key, x.change, case x.change when 'resolved' then a.level else c.level end,
         c.detail, c.observed, c.items, c.runbook, coalesce(a.opened_at, now())
  from ops.health_checks() c
  left join ops.alerts a on a.check_key = c.check_key
  cross join lateral (select case
    when c.status = 'fail' and (a.check_key is null or (c.level = 'page' and a.level = 'ticket'))
      then 'opened'
    when c.status = 'fail' and a.sent_at <= now() - make_interval(hours => greatest(1,
           case c.level when 'page' then kernel.config_int('ops.alert_repeat_page_hours', 4)
                        else kernel.config_int('ops.alert_repeat_ticket_hours', 24) end))
      then 'still'
    when c.status in ('pass', 'skip') and a.check_key is not null then 'resolved'
    end) x (change)
  where x.change is not null
  order by case when x.change = 'resolved' then 1 else 0 end,
           case c.level when 'page' then 0 else 1 end, c.check_key
$$;

-- Records what was sent: an array of {check_key, change, level, opened_at} as
-- ops.health_alerts() gave them. Returns how many rows changed.
create function ops.mark_alerts(sent jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  closed integer;
  kept integer;
begin
  delete from ops.alerts a
  using jsonb_to_recordset(mark_alerts.sent) s (check_key text, change text)
  where s.change = 'resolved' and a.check_key = s.check_key;
  get diagnostics closed = row_count;
  insert into ops.alerts as a (check_key, level, opened_at, sent_at)
  select s.check_key, s.level, s.opened_at, now()
  from jsonb_to_recordset(mark_alerts.sent)
    s (check_key text, change text, level text, opened_at timestamptz)
  join ops.expectations e on e.key = s.check_key
  where s.change in ('opened', 'still')
  on conflict (check_key) do update set level = excluded.level, sent_at = excluded.sent_at;
  get diagnostics kept = row_count;
  return closed + kept;
end
$$;

-- ok: health-watch finished a good run within its fail_after. late: it did not. off: it has
-- never run here.
create function ops.health_pulse()
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when r.first_at is null then 'off'
    when coalesce(r.ok_at, r.first_at) < now() - e.fail_after then 'late'
    else 'ok' end
  from ops.expectations e
  cross join lateral (
    select min(j.started_at) as first_at,
           max(j.started_at) filter (where j.status = 'ok') as ok_at
    from kernel.job_runs j where j.job = e.subject
  ) r
  where e.key = 'job_health_watch'
$$;

-- Asks the health-watch function to run. With test, it sends one test alert to every
-- channel instead: `select ops.health_watch_tick(true);` from the SQL editor.
create function ops.health_watch_tick(test boolean default false)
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
    url := rtrim(base_url, '/') || '/health-watch',
    body := jsonb_build_object('test', health_watch_tick.test),
    headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
    timeout_milliseconds := 60000
  );
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-health-watch', '*/5 * * * *', 'select ops.health_watch_tick()');
  end if;
end
$$;

-- Privileges and api wrappers (service role only) ---------------------------------------------

revoke execute on function
  ops.health_alerts(), ops.mark_alerts(jsonb), ops.health_pulse(), ops.health_watch_tick(boolean)
from public, anon, authenticated, service_role;

create function api.health_alerts()
returns table (
  check_key text, change text, level text, detail text, observed bigint, items bigint,
  runbook text, opened_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$ select * from ops.health_alerts() $$;

create function api.mark_alerts(sent jsonb)
returns integer
language sql
security definer
set search_path = ''
as $$ select ops.mark_alerts(mark_alerts.sent) $$;

create function api.health_pulse()
returns text
language sql
stable
security definer
set search_path = ''
as $$ select ops.health_pulse() $$;

revoke execute on function api.health_alerts(), api.mark_alerts(jsonb), api.health_pulse()
from public, anon, authenticated;
grant execute on function api.health_alerts(), api.mark_alerts(jsonb), api.health_pulse()
to service_role;

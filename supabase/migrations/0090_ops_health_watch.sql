-- 0090 ops: health alerts reach a person (monitoring plan v2, M6, and the health
-- endpoint of M7; sections 2.2 F0, 3.6 and 4.4).
--
-- Each 5 minutes cron calls the health-watch function. It reads api.health_alerts(), sends
-- what is due (ntfy to the phone, Sentry by mail), and records with api.mark_alerts() what
-- each channel took. ops.alerts has one row per failing period of a check: when it began,
-- its level, and when each channel last took it. So a check is reported when it starts to
-- fail, again after ops.alert_repeat_page_hours (4) or ops.alert_repeat_ticket_hours (24)
-- while it still fails, and once when it passes again; what a channel refused is due again
-- on the next run, for that channel only.
-- A ticket that becomes a page is due again at once. The level never goes back down while
-- the check fails, so a check moving between the two doesn't page each time.
-- A warning sends nothing: it either clears or becomes a failure within hours, and
-- api.health_checks() shows it meanwhile. A warning doesn't close an alert either, so a
-- check hovering at its threshold is reported once. A check that is no longer watched
-- closes its alert without a word.
-- A failing period ends when the check passes, or when it has not failed for
-- ops.alert_repeat_ticket_hours. The next failure is a new period, due on every channel
-- (and a new Sentry issue), even while the phone still has to hear of the last recovery.
--
-- api.health_pulse() is what the public health function shows: whether health-watch itself
-- still works. Nothing inside the project can report that it has stopped, so an outside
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
  opened_at timestamptz not null default now(),
  failed_at timestamptz not null default now(),
  -- When it passed again; the row then waits only for the phone to hear so.
  passed_at timestamptz,
  -- When each channel last took it; null while it has not.
  phone_at timestamptz,
  mail_at timestamptz,
  -- The phone heard of this period, at any level.
  phone_told boolean not null default false
);
alter table ops.alerts enable row level security;
revoke all on ops.alerts from public, anon, authenticated;
grant select on ops.alerts to service_role;

-- Opens a row for each check that starts to fail, then returns every open alert, pages
-- first. Counts and codes only, like ops.health_checks(). phone_due and mail_due say
-- whether that channel should be told now (for resolved: the phone only, and only when it
-- was told of the failure).
create function ops.health_alerts()
returns table (
  check_key text, resolved boolean, level text, detail text, observed bigint, items bigint,
  runbook text, opened_at timestamptz, phone_due boolean, mail_due boolean, repeated boolean
)
language plpgsql
set search_path = ''
as $$
declare
  page_every interval := make_interval(
    hours => greatest(1, kernel.config_int('ops.alert_repeat_page_hours', 4)));
  ticket_every interval := make_interval(
    hours => greatest(1, kernel.config_int('ops.alert_repeat_ticket_hours', 24)));
begin
  -- Nothing to say about a check that is no longer watched, or that passed before the
  -- phone heard it had failed.
  delete from ops.alerts a using ops.health_checks() c
  where c.check_key = a.check_key
    and (c.status = 'skip' or (c.status = 'pass' and not a.phone_told));
  update ops.alerts a set passed_at = coalesce(a.passed_at, now())
  from ops.health_checks() c where c.check_key = a.check_key and c.status = 'pass';
  -- The last period is over: the same check failing now is a new one.
  delete from ops.alerts a using ops.health_checks() c
  where c.check_key = a.check_key and c.status = 'fail'
    and (a.passed_at is not null or a.failed_at < now() - ticket_every);

  insert into ops.alerts as a (check_key, level)
  select c.check_key, c.level from ops.health_checks() c where c.status = 'fail'
  on conflict on constraint alerts_pkey do update
    set failed_at = now(),
        phone_at = case when a.level = 'ticket' and excluded.level = 'page' then null
                        else a.phone_at end,
        mail_at = case when a.level = 'ticket' and excluded.level = 'page' then null
                       else a.mail_at end,
        level = case when excluded.level = 'page' then 'page' else a.level end;

  return query
  select a.check_key, a.passed_at is not null, a.level, c.detail, c.observed, c.items, c.runbook,
         a.opened_at,
         a.passed_at is not null or a.phone_at is null or a.phone_at <= now() - x.every,
         a.passed_at is null and (a.mail_at is null or a.mail_at <= now() - x.every),
         a.phone_told or a.mail_at is not null
  from ops.alerts a
  join ops.health_checks() c on c.check_key = a.check_key
  cross join lateral (
    select case a.level when 'page' then page_every else ticket_every end as every) x
  where a.passed_at is not null or c.status = 'fail'
  order by a.passed_at is not null, a.level, a.check_key;
end
$$;

-- Records what the channels took: an array of {check_key, resolved, phone, mail}. A
-- resolved alert is closed. Returns how many rows changed.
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
  using jsonb_to_recordset(mark_alerts.sent) s (check_key text, resolved boolean)
  where s.resolved and a.check_key = s.check_key;
  get diagnostics closed = row_count;
  update ops.alerts a
  set phone_at = case when s.phone then now() else a.phone_at end,
      mail_at = case when s.mail then now() else a.mail_at end,
      phone_told = a.phone_told or coalesce(s.phone, false)
  from jsonb_to_recordset(mark_alerts.sent)
    s (check_key text, resolved boolean, phone boolean, mail boolean)
  where not coalesce(s.resolved, false) and a.check_key = s.check_key;
  get diagnostics kept = row_count;
  return closed + kept;
end
$$;

-- ok: a health-watch run ended well within its fail_after. late: none did. off: it has
-- never run here, or not within the time run records are kept (90 days). Three index lookups, since
-- anyone can call the function that reads this.
create function ops.health_pulse()
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when first.at is null then 'off'
    when coalesce(good.at, first.at) < now() - e.fail_after then 'late'
    else 'ok' end
  from ops.expectations e
  left join lateral (
    select j.started_at as at from kernel.job_runs j
    where j.job = e.subject order by j.started_at limit 1) first on true
  left join lateral (
    select j.started_at as at from kernel.job_runs j
    where j.job = e.subject and j.status = 'ok' and j.started_at >= now() - e.fail_after
    order by j.started_at desc limit 1) good on true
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
  check_key text, resolved boolean, level text, detail text, observed bigint, items bigint,
  runbook text, opened_at timestamptz, phone_due boolean, mail_due boolean, repeated boolean
)
language sql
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

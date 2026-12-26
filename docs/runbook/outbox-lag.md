# Outbox lag

Check `outbox_lag`. Owner: Logan. Level: page (ticket for events in retry backoff). Warn after 5 minutes, fail after 10.

## What it means

`kernel.emit()` writes every state change to `kernel.domain_events`. The `dispatch-events` function, started each minute by the `kv-dispatch-events` cron job, delivers them (notifications, screening, push). The check reports how long the oldest claimable event (neither delivered nor parked, its `next_attempt_at` passed) has waited since it could be claimed (`lag_seconds`, page). A growing lag means the dispatcher has stopped: members get no notifications or pushes, and new posts are not screened. Events waiting out a retry backoff after a failed delivery are graded by age since they were emitted, at ticket level (`retry_lag_seconds`): a route keeps failing, but the dispatcher runs.

## First checks

1. Outbox health: `select * from api.outbox_status();` (lag in seconds, pending, parked).
2. Recent runs: `select id, started_at, status, stats, error from kernel.job_runs where job = 'dispatch-events' order by id desc limit 10;` No row in the last few minutes: the function is not being called. Rows with `failed`: read `error`.
3. The cron job: `select jobname, active from cron.job where jobname = 'kv-dispatch-events';` and its last ticks: `select status, return_message, start_time from cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'kv-dispatch-events') order by start_time desc limit 5;`
4. The call itself: `select id, status_code, error_msg, created from net._http_response order by id desc limit 10;` A 401 means the cron secret and the function secret differ ([rotating secrets](rotate-secrets.md)). A 404 means the function is not deployed.
5. The events waiting: `select id, event_type, attempts, last_error, next_attempt_at from kernel.domain_events where delivered_at is null and parked_at is null order by id limit 20;` (`last_error` holds codes only). `circuit_open` means a provider was down during a run; the events retry on their own.
6. Function logs in the Supabase dashboard (Edge Functions, `dispatch-events`): `event_parked`, route failures.

## Fix

- Function missing or old: `supabase functions deploy dispatch-events --no-verify-jwt --project-ref <ref>`.
- Vault secrets missing (the tick does nothing without them): store `kv_functions_url` and `kv_cron_secret` as in `docs/agents/session-facts.md`.
- A route keeps failing for one event type: fix that route, then let the retries run. An event retries with backoff up to `kernel.dispatch_max_attempts` (8), then it is parked.
- Parked events, once the cause is fixed: put them back in the queue: `update kernel.domain_events set parked_at = null, attempts = 0, next_attempt_at = now() where parked_at is not null and id in (...);` Routes are idempotent, so a second delivery is safe.
- Events that waited longer than `notifications.max_event_age_hours` (24) are delivered and screened like the rest, but messages, comments, follows and reminders that old make no notice: nobody gets last week's activity as today's. Claims and join requests still waiting, claim decisions, and changes to an event still ahead do.
- Once the dispatcher runs again, the lag falls within a few minutes; the check passes when the oldest waiting event is younger than 5 minutes.

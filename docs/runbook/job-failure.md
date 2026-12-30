# Cron job failure

Checks `job_*`. Owner: Logan. Level: page for `job_dispatch_events` and `job_send_push`, ticket for the rest.

## What it means

Each job writes a `kernel.job_runs` row per run (`running`, then `ok` or `failed`). A check fails when a job has not run within its threshold, when its newest runs failed (3 in a row for the dispatcher, `send-push`, the screening sweep and `health-watch`, 1 for the others), or when a run has stayed `running` for more than `ops.stuck_run_minutes` (10) with no finished run after it (a ticket, even for the dispatcher). It reports the worst of the three. A job that has never run warns until its `fail_after` has passed since its expectation row was made, then fails. A SQL job that raises an error leaves no row at all, so for those a failure shows up as a missed run.

| Check | Cron job | `job_runs` name | Schedule | What stops |
| --- | --- | --- | --- | --- |
| `job_dispatch_events` | `kv-dispatch-events` | `dispatch-events` | each minute | Notifications, screening, push (see [outbox lag](outbox-lag.md)) |
| `job_identity_cleanup_pending` | `kv-identity-cleanup-pending` | `identity_cleanup_pending` | 09:15 UTC | Unfinished sign-ups are not removed |
| `job_media_cleanup` | `kv-media-cleanup` | `media-cleanup` | 09:30 UTC | Unused and never-registered uploads are not deleted |
| `job_photo_backup` | `kv-photo-backup` | `photo-backup` | 10:00 UTC | New photos get no copy outside Supabase, and old copies are not deleted (see [photo backup](photo-backup.md)) |
| `job_moderation_prune_rate_counters` | `kv-moderation-prune-rate-counters` | `moderation_prune_rate_counters` | 09:30 UTC | Old rate-limit counters pile up |
| `job_events_reminders` | `kv-events-reminders` | `events_scan_reminders`, only when it reminds (`skip`) | each minute | Event reminders |
| `job_moderation_end_suspensions` | `kv-moderation-end-suspensions` | `moderation_end_suspensions` | every 5 minutes | Suspended members are not reinstated on time |
| `job_moderation_expire_evidence` | `kv-moderation-expire-evidence` | `moderation_expire_evidence` | 09:45 UTC | Old evidence is kept past its retention |
| `job_feedback_prune` | `kv-feedback-prune` | `feedback_prune` | 09:20 UTC | Old feedback reply addresses, IP hashes, screenshot lists and items are kept past their retention (see [feedback](feedback.md)) |
| `job_feedback_erase` | `kv-feedback-erase` | `feedback-erase` | 09:10 and 21:10 UTC | A deleted account's feedback text stays in its public issues; a run with a failed item is `failed` (see [feedback](feedback.md#erasing-feedback-when-an-account-is-deleted)) |
| `job_notifications_prune` | `kv-notifications-prune` | `notifications_prune` | 07:50 UTC | Old notifications and delivery marks pile up (see below) |
| `job_ops_prune` | `kv-ops-prune` | `ops_prune` | 07:40 UTC | Old run records, daily SLO figures and delivered events pile up (see below) |
| `job_ops_sli_daily` | `kv-ops-sli-daily` | `ops_sli_daily` | 07:10 UTC | The daily SLO figures ([SLO report](slo-report.md)) |
| `job_health_watch` | `kv-health-watch` | `health-watch` | every 5 minutes | Alerts (see [alerts](alerts.md)) |
| `job_robot_*` | `kv-robot-check` | `robot-sign-in`, `robot-home`, `robot-block`, `robot-leak`; `robot-post`, `robot-photo`, `robot-comment`, `robot-message`, `robot-going`, `robot-report`, `robot-join-group` | every 15 minutes, once turned on; those that write once a day | The robots' tries (see [robots](robot-check.md)) |
| `job_delete_account` | `kv-delete-account` | `delete-account` | 09:00 UTC | See [purge failure](purge-failure.md) |
| `job_send_push` | `kv-send-push` | `send-push` (also each call from the dispatcher) | each minute | Pushes |
| `job_screening_sweep` | `kv-screening-sweep` | `screening-sweep` | every 15 minutes | The screening backlog |

`send-push` and the screening sweep record every run since migration 0066. A run that ends on an outage is `failed`, with the code that stopped it in `error` (for the sweep, `backlog:<code>` when it could not read the backlog); the counts are in `stats`. A sweep with screening off (no provider key) is `ok` with `"off": true`. Event reminders report `skip`: `events.scan_reminders()` writes an `ok` row only when it reminds someone, and when it raises its transaction rolls back and leaves no row, so no row can show it failing. Until it records every run, read its cron ticks (step 2 below).

Run records are kept 90 days (`ops.job_runs_keep_days`), daily SLO figures 13 months (`ops.sli_daily_keep_months`), delivered events 90 days (`kernel.events_keep_days`), and the keys of recent sends 7 days (`kernel.request_keys_keep_days`); `kv-ops-prune` deletes older rows each morning and records how many in its own run. `kv-notifications-prune` does the same for notifications, kept 90 days (`notifications.keep_days`). Waiting and parked events are never deleted. To change a length, update its `kernel.config` value (at least 7 days, 1 day for the keys, or 2 months for the SLO figures, are always kept). `0` doesn't turn a prune off: it keeps the minimum. To stop one, unschedule its cron job, or set 36500 days; a much larger number makes the job fail.

## First checks

1. The runs: `select id, started_at, finished_at, status, stats, error from kernel.job_runs where job = '<job_runs name>' order by id desc limit 10;`
2. The cron ticks: `select status, return_message, start_time from cron.job_run_details where jobid = (select jobid from cron.job where jobname = '<cron job>') order by start_time desc limit 5;` A SQL job's error is in `return_message`.
3. Jobs that call a function (`dispatch-events`, `media-cleanup`, `photo-backup`, `delete-account`, `send-push`, the sweep): the HTTP answer in `net._http_response` and the function's logs in the Supabase dashboard.
4. The job is active: `select jobname, schedule, active from cron.job order by jobname;`

## Fix

- A SQL job that errors: read `return_message`, fix the cause in a new migration, then run the job once by hand from the SQL editor (for example `select moderation.end_suspensions();`).
- `send-push` or the sweep failing with `provider_unavailable`, `timeout` or `network`: the outside service is down (Expo for pushes, the moderation provider for the sweep). Check its status page; nothing is lost, the next runs take the queue and the backlog. `provider_config` means a key is wrong: a person fixes it (the FCM or APNs keys in EAS, or `KV_SCREENING_API_KEY`).
- `media-cleanup` with `failed` in its stats: Storage refused a delete. The next run lists the same files again. `unrecognised` is a count of old files outside the `<account>/<media id>/` shape that are still there after the run; the next runs remove them. Storage takes no new ones from the app, so look at who puts them there if the count doesn't fall to 0.
- A function job: redeploy the function (the `functions` job in [Hosted jobs](../agents/hosted-jobs.md), or `supabase functions deploy <name> --no-verify-jwt --project-ref <ref>`), check the Vault secrets and the cron secret ([rotating secrets](rotate-secrets.md)).
- A stuck run (the process died mid-run): the next finished run clears it; to clear it now, close it: `select kernel.finish_job(<id>, 'failed', '{}', 'closed by hand');`
- A paused or missing cron job: `select cron.alter_job((select jobid from cron.job where jobname = '<cron job>'), active := true);`. A missing job is restored by re-running the `cron.schedule` line from its migration.

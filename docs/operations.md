# Operations

This document describes how to tell whether a running Nouzòt project is healthy, and where to look when it isn't. The SQL needs access to the project's SQL editor, which only the owner has. You can run the same queries against [a local database](getting-started.md#a-local-database).

Step-by-step fixes are in the [runbook](runbook/README.md). This document explains the parts and points to the right page.

## Check the system's health

Run this query:

```sql
select * from api.health_checks();
```

It returns one row for each check, with the worst first. Each row has a status, a number, a short code, and the runbook page to open.

| Status | Meaning |
| --- | --- |
| `pass` | The check is fine |
| `warn` | It's a little late, or a job that runs often has failed once or twice in a row |
| `fail` | It needs action. For most jobs, one failed run is enough |
| `skip` | It isn't measured yet |

Each check also has a level. A `page` check covers something that members notice within minutes, such as push notifications. A `ticket` check can wait until the next day.

The `health-watch` function reads these checks every five minutes, and sends an alert to a phone and by email when one starts to fail. It isn't turned on for any hosted project yet, so until then someone has to run the query. For how it works and how to turn it on, see [Alerts](runbook/alerts.md).

On a new database, checks for jobs that have never run start as `warn` and then turn to `fail`, and so does `outbox_lag` once there are events to deliver. That's expected until the functions and their secrets are in place, and it's normal on a local database. `sync_sources` shows `warn` until the first sync.

For every check and its limits, see [The checks](runbook/README.md#the-checks).

## Check from outside

The public `health` function answers `GET https://<project ref>.supabase.co/functions/v1/health`. It needs no key, and it returns codes only.

| Answer | Meaning |
| --- | --- |
| 200, `"watch": "ok"` | The project works, and so do its alerts |
| 200, `"watch": "off"` | The project works, but `health-watch` has not run, ever or in the last 90 days |
| 503, `watch_late` | The project works, but its alerts don't: no run of `health-watch` has ended well for 30 minutes |
| Another error, or no answer | The functions or the database are down |

## Find the right page

| What you see | Start here |
| --- | --- |
| Notifications or feed updates are late, or `outbox_lag` fails | [Outbox lag](runbook/outbox-lag.md) |
| A `job_` check fails | [Cron job failure](runbook/job-failure.md) |
| Articles or events from an outside source stop | [Sync or import failure](runbook/sync-failure.md) |
| An account isn't erased on time | [Purge failure](runbook/purge-failure.md) |
| Reports wait too long | [Moderation queue too old](runbook/moderation-queue.md) |
| Alerts don't arrive | [Alerts](runbook/alerts.md) |
| Feedback doesn't arrive | [Feedback not sent](runbook/feedback.md) |
| Content was hidden by mistake | [Restoring hidden content](runbook/restore-hidden-content.md) |
| A wave of spam accounts | [Pausing sign-ups](runbook/pause-sign-ups.md) |
| A secret may have leaked | [Rotating secrets](runbook/rotate-secrets.md) |

For everyday moderation work, see [Moderation duty](runbook/moderation-duty.md).

## Scheduled jobs

`pg_cron` runs the jobs inside Postgres. All times are in UTC. For the list, see [Cron job failure](runbook/job-failure.md).

Most jobs write a row to `kernel.job_runs` each time they run. To see the latest runs, use this query:

```sql
select job, status, started_at, finished_at, stats
from kernel.job_runs
order by id desc
limit 20;
```

If the jobs that call Edge Functions leave no rows, check that the two Vault secrets exist. Without them, those jobs do nothing and report no error.

## Reports

| Report | Query | What it shows |
| --- | --- | --- |
| [Weekly report](runbook/weekly-report.md) | `select * from api.weekly_report();` | Active members, new members, posts, and moderation speed |
| [SLO report](runbook/slo-report.md) | `select * from api.sli_report();` | How often events, screening, and reminders were on time |

Both reports hold only counts and percentages. They never include text that a member wrote.

## Logs

Edge Functions write one line of JSON for each event. A line has an event name, IDs, and short codes. It never has post text, email addresses, or tokens. To read the logs, open the function in the Supabase dashboard.

The phone app's crash reports go to Sentry once a build has its settings. See [Error reporting](integrations.md#error-reporting).

## Settings

Limits and switches are rows in `kernel.config`. To see them, use this query:

```sql
select key, value from kernel.config order by key;
```

Most new values take effect without a new app version. The exceptions are `content.max_photos`, `media.max_bytes`, `actors.claim_max_photos`, `events.max_days_ahead`, and `events.max_length_days`. The app has its own copy of these limits, so change both. Some examples are the daily feedback limit and how often outside feeds are read. A new waiting time for account deletion applies only to requests made after the change.

If you raise a limit on photos, posts, or page claims, also raise `moderation.limit_photo_new`, `moderation.limit_photo_standard`, and `moderation.limit_photo_low`, the number of photos an account can upload in a day.

Limits for health checks are in `ops.expectations`. Change those with a migration.

## Add a job, a queue, or a sync

A pull request that adds background work must also make it visible:

1. Record each run in `kernel.job_runs`. A queue doesn't need this step.
2. Add a row to `ops.expectations` with the limits, the level, the owner, and a runbook page.
3. Add the check to the table in `docs/runbook/README.md`. If no page fits, write one.

Tests fail if a scheduled job has no row in `ops.expectations`.

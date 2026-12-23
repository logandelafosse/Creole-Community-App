# Runbook

What to do when something stops. One person runs the app today: Logan owns every alert.

## The checks

`ops.expectations` (migration `0062_ops_health.sql`) declares every check: what it watches, its warn and fail thresholds, its level, its owner and its page here. Read them all in one query from the Supabase SQL editor:

```sql
select * from api.health_checks();
```

Each row is `pass`, `warn`, `fail` or `skip`, worst first, with a number (`observed`: seconds for an age, else a count), how many items it counts (`items`), a code (`detail`), the level, the owner and the runbook page. Ids and counts only; no member text. A check grades each of its parts (for a job: time since its last run, failed runs in a row, stuck runs) and reports the worst one, with that part's level: a stuck run or an event in retry backoff is a ticket even on a page-level check.

| Check | Watches | Warn | Fail | Level | Page |
| --- | --- | --- | --- | --- | --- |
| `outbox_lag` | How long the oldest claimable event in `kernel.domain_events` has waited (`lag_seconds`); events waiting out a retry backoff, by age, are a ticket (`retry_lag_seconds`) | 5 min | 10 min | page | [outbox-lag.md](outbox-lag.md) |
| `job_dispatch_events` | `dispatch-events` runs (each minute) | 5 min without a run, or 1 failed run | 10 min, or 3 failed runs in a row | page | [job-failure.md](job-failure.md) |
| `job_*` (daily jobs) | `kernel.job_runs` per job | 25 h without a run | 28 h, or 1 failed run | ticket | [job-failure.md](job-failure.md) |
| `job_feedback_erase` | `feedback-erase` runs (09:10 and 21:10 UTC) | 13 h without a run | 16 h, or 1 failed run | ticket | [job-failure.md](job-failure.md) |
| `job_moderation_end_suspensions` | Each 5 minutes | 15 min | 30 min, or 1 failed run | ticket | [job-failure.md](job-failure.md) |
| `job_send_push` | `send-push` runs (each minute, and after a delivery) | 5 min without a run, or 1 failed run | 10 min, or 3 failed runs in a row | page | [job-failure.md](job-failure.md) |
| `job_screening_sweep` | Screening sweeps (every 15 minutes) | 35 min without a run, or 1 failed sweep | 50 min, or 3 failed sweeps in a row | ticket | [job-failure.md](job-failure.md) |
| `job_events_reminders` | Not checked yet (`skip`): it records a run only when it reminds someone, always `ok`, and when it raises it leaves no row, so no row can show it failing | | | ticket | [job-failure.md](job-failure.md) |
| `sync_sources` | `sources.sync_state` for Jou Jòrdi's feed and the Nouzòt import | a failed run, a feed never synced, or no good feed run in 3 intervals (90 min) | no good run in 6 intervals (3 h) after a failure (feeds: no good run in 6 intervals) | ticket | [sync-failure.md](sync-failure.md) |
| `purge_overdue` | Accounts past `purge_at` and not purged | 26 h past | 48 h past | ticket | [purge-failure.md](purge-failure.md) |
| `moderation_cases` | Open moderation cases | 12 h old | 24 h old | ticket | [moderation-queue.md](moderation-queue.md) |
| `feedback_unsent` | Feedback items admitted but not yet filed as an issue (`feedback.submissions`, state `pending`) | 10 min old | 1 h old | ticket | [feedback.md](feedback.md) |
| `feedback_unerased` | A deleted account's feedback issues not yet erased in the private repo (`feedback.erasures`, not done) | 26 h old | 2 days old | ticket | [feedback.md](feedback.md#erasing-feedback-when-an-account-is-deleted) |

A run left `running` for more than `ops.stuck_run_minutes` (10), with no finished run of the same job after it, fails its check at ticket level; the next finished run clears it. A job that has never run warns (`never_ran`) until its `fail_after` has passed since its expectation row was made (`ops.expectations.created_at`), then fails. A fresh database therefore shows the recording jobs and the never-synced feed as `warn`.

The thresholds are the monitoring plan's starting values (monitoring plan v2, sections 3.6, 3.7, 3.11 to 3.13). Change one with a new migration that updates its `ops.expectations` row. The sync row leaves its thresholds empty, so they follow `sources.sync_interval_minutes` in `kernel.config` (3 times to warn, 6 times to fail; 90 min and 3 h with the 30-minute placeholder).

**Levels.** A `fail` at page level should reach the phone at any hour. Any other `warn` or `fail` goes to the daily mail.

**Adding a job, queue or sync.** A job or sync writes `kernel.job_runs` and its PR adds its `ops.expectations` row; a queue adds a backlog row (kind `queue`). pgTAP 100 and `tools/__tests__/runbook.test.js` fail on a `kv-` cron job with no row.

## How alerts reach Logan (his choice; nothing is sent yet)

Nothing reads `api.health_checks()` on a schedule yet. The next step is the `health-watch` Edge Function (monitoring plan M6): every 5 minutes it calls `api.health_checks()` and sends each new `fail` or `warn` out. It needs hosted secrets, so it comes after the hosted projects exist. All paths below are free (monitoring plan 4.4):

1. **Email (the default).** Sentry's free Developer plan sends alert mail. Send it to an address whose mail notifies at any hour.
2. **ntfy.** `health-watch` posts each page-level alert to a topic on the public ntfy.sh server; the free ntfy app on the phone shows it. The topic name is the only password, so it is a long random value kept as a function secret, and alerts carry check names and counts only. It does not depend on our own push keys.
3. **Later, a direct push** to Logan's own device once push keys exist.

The plan recommends 1 and 4 together (email and ntfy). Until then, run the query above, or open the Supabase dashboard.

## Pages

Alerts:

- [Outbox lag](outbox-lag.md)
- [Cron job failure](job-failure.md)
- [Sync or import failure](sync-failure.md)
- [Purge failure](purge-failure.md)
- [Moderation queue too old](moderation-queue.md)
- [Feedback not sent](feedback.md)

Tasks:

- [Moderation duty](moderation-duty.md)
- [Restoring hidden content](restore-hidden-content.md)
- [Rotating secrets](rotate-secrets.md)
- [SLO report](slo-report.md)
- [Re-running a sync or an import](rerun-import.md)
- [Pausing sign-ups](pause-sign-ups.md)
- [Weekly report](weekly-report.md)

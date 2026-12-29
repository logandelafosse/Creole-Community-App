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
| `outbox_parked` | Events given up after 8 failed tries (parked) that nobody has put back or acknowledged yet | | any | ticket | [outbox-lag.md](outbox-lag.md) |
| `job_dispatch_events` | `dispatch-events` runs (each minute) | 5 min without a run, or 1 failed run | 10 min, or 3 failed runs in a row | page | [job-failure.md](job-failure.md) |
| `job_*` (daily jobs) | `kernel.job_runs` per job | 25 h without a run | 28 h, or 1 failed run | ticket | [job-failure.md](job-failure.md) |
| `job_photo_backup` | `photo-backup` runs (10:00 UTC). A run fails too when a photo has had no copy for a day, a copy is days late to be deleted, or a photo is gone from Storage | 25 h without a run | 28 h, or 1 failed run | ticket | [photo-backup.md](photo-backup.md) |
| `job_feedback_erase` | `feedback-erase` runs (09:10 and 21:10 UTC) | 13 h without a run | 16 h, or 1 failed run | ticket | [job-failure.md](job-failure.md) |
| `job_moderation_end_suspensions` | Each 5 minutes | 15 min | 30 min, or 1 failed run | ticket | [job-failure.md](job-failure.md) |
| `job_send_push` | `send-push` runs (each minute, and after a delivery) | 5 min without a run, or 1 failed run | 10 min, or 3 failed runs in a row | page | [job-failure.md](job-failure.md) |
| `job_screening_sweep` | Screening sweeps (every 15 minutes) | 35 min without a run, or 1 failed sweep | 50 min, or 3 failed sweeps in a row | ticket | [job-failure.md](job-failure.md) |
| `job_health_watch` | `health-watch` runs (every 5 minutes) | 15 min without a run, or 1 failed run | 30 min, or 3 failed runs in a row | ticket | [alerts.md](alerts.md) |
| `job_robot_sign_in`, `job_robot_home`, `job_robot_block` | Whether our robots can sign in, load Home and block (every 15 minutes, once turned on) | 1 failed try; without a run, 35 min for sign-in and 2 h 35 min for the others | 2 failed tries in a row; without a run, 50 min and 2 h 50 min | ticket | [robot-check.md](robot-check.md) |
| `job_robot_post`, `job_robot_photo`, `job_robot_comment`, `job_robot_message`, `job_robot_going`, `job_robot_report`, `job_robot_join_group` | Whether our robots can post, send a photo, comment, message, go to an event, report and join (once a day, and after an update) | 1 failed try, or 26 h without one | 2 failed tries in a row, or 50 h | ticket | [robot-check.md](robot-check.md) |
| `job_robot_leak` | Whether a block between two robots hides them from each other | 2 h 35 min without a look | any, or 2 h 50 min without a look | page | [robot-check.md](robot-check.md) |
| `job_events_reminders` | Not checked yet (`skip`): it records a run only when it reminds someone, always `ok`, and when it raises it leaves no row, so no row can show it failing | | | ticket | [job-failure.md](job-failure.md) |
| `sync_sources` | `sources.sync_state` for Jou Jòrdi's feeds and the Nouzòt import | a failed run, no feed on, an active feed not read yet, or no good read of one in 3 intervals (3 h) | no good read of an active feed in 6 intervals (6 h), counted from when it was switched on if it has had none; the import: a failed run and no good one in 6 intervals | ticket | [sync-failure.md](sync-failure.md) |
| `purge_overdue` | Accounts past `purge_at` and not purged | 26 h past | 48 h past | ticket | [purge-failure.md](purge-failure.md) |
| `moderation_cases` | Open moderation cases | 12 h old | 24 h old | ticket | [moderation-queue.md](moderation-queue.md) |
| `feedback_unsent` | Feedback items admitted but not yet filed as an issue (`feedback.submissions`, state `pending`) | 10 min old | 1 h old | ticket | [feedback.md](feedback.md) |
| `feedback_unerased` | A deleted account's feedback issues not yet erased in the private repo (`feedback.erasures`, not done) | 26 h old | 2 days old | ticket | [feedback.md](feedback.md#erasing-feedback-when-an-account-is-deleted) |

A run left `running` for more than `ops.stuck_run_minutes` (10), with no finished run of the same job after it, fails its check at ticket level; the next finished run clears it. A job that has never run warns (`never_ran`) until its `fail_after` has passed since its expectation row was made (`ops.expectations.created_at`), then fails. A fresh database therefore shows the recording jobs and the feeds, all still off, as `warn`.

The thresholds are the monitoring plan's starting values (monitoring plan v2, sections 3.6, 3.7, 3.11 to 3.13). Change one with a new migration that updates its `ops.expectations` row. The sync row leaves its thresholds empty, so they follow `sources.sync_interval_minutes` in `kernel.config` (3 times to warn, 6 times to fail; 3 h and 6 h with its 60 minutes).

**Levels.** A `fail` at page level reaches the phone at any hour. A `fail` at ticket level goes to mail. A `warn` is not sent.

**Adding a job, queue or sync.** A job or sync writes `kernel.job_runs` and its PR adds its `ops.expectations` row; a queue adds a backlog row (kind `queue`). pgTAP 100 and `tools/__tests__/runbook.test.js` fail on a `kv-` cron job with no row.

## How alerts reach Logan

Every 5 minutes the `health-watch` function sends each check that starts to `fail`: a page to the phone through ntfy, and every failure to Sentry, which sends mail (or to the phone, quietly, when Sentry is off or refuses it). Both are free, and each is off until its secret is set. [Alerts](alerts.md) has what is sent, how to turn it on per project, and how to send a test. Dev has the Sentry half on; where neither is on, run the query above.

The `health` function answers a check from outside: `https://<project ref>.supabase.co/functions/v1/health` gives 200, or 503 when no `health-watch` run has ended well for 30 minutes.

## Pages

Alerts:

- [Outbox lag](outbox-lag.md)
- [Cron job failure](job-failure.md)
- [Sync or import failure](sync-failure.md)
- [Purge failure](purge-failure.md)
- [Moderation queue too old](moderation-queue.md)
- [Feedback not sent](feedback.md)
- [A robot can't do what a member does](robot-check.md)
- [Photo backup fails, or photos are lost](photo-backup.md)
- [Alerts don't arrive, or need setting up](alerts.md)

Tasks:

- [Database backup: check it, restore it, rehearse it](database-backup.md)
- [Moderation duty](moderation-duty.md)
- [Restoring hidden content](restore-hidden-content.md)
- [Rotating secrets](rotate-secrets.md)
- [SLO report](slo-report.md)
- [Re-running a sync or an import](rerun-import.md)
- [News feeds: switch on or off, check, add a publisher](news-feeds.md)
- [Pausing sign-ups](pause-sign-ups.md)
- [Weekly report](weekly-report.md)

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

Three robot accounts also try the app on the projects where they're turned on, signing in, Home and blocking every 15 minutes, and posting, photos, comments, messages, events, reports and joining once a day, and their checks (`job_robot_*`) say which part stopped working. See [Robots](runbook/robot-check.md).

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
| A member was deleted with **Delete user** in the Supabase dashboard | [After a dashboard delete](runbook/purge-failure.md#after-a-dashboard-delete) |
| Data in the database is lost or damaged | [Database backup](runbook/database-backup.md#restore) |
| A secret may have leaked | [Rotating secrets](runbook/rotate-secrets.md) |

For everyday moderation work, see [Moderation duty](runbook/moderation-duty.md).

## Remove a member

Never use **Delete user** in the Supabase dashboard (Authentication, Users) on anyone who has signed up. It removes the sign-in record and the rows that hang from it, but it skips the steps that erase an account:

- The member's photos and other files stay in Storage.
- Groups that they owned have no owner, and a page that only they managed can't be claimed again.
- Evidence from reports about them has no end date.
- A stored Sign in with Apple token is dropped without asking Apple to revoke it.
- It doesn't check whether the person is the last admin.

Use one of these instead:

| You want to | Do this |
| --- | --- |
| Stop someone from taking part for a while | Suspend them in the app. See [Moderation duty](runbook/moderation-duty.md) |
| Help someone who wants to leave | Ask them to use **Delete account** in the app's settings |
| Delete an account yourself, for someone who can't sign in, or one that stopped partway through signing up | Request the deletion for them, as follows |

To request a deletion for someone else, make sure that the request comes from the person whose account it is, and then do the following in the SQL editor:

1. Find the account's ID:

   ```sql
   select a.account_id, a.access_state
   from identity.accounts a
   join auth.users u on u.id = a.account_id
   where u.email = 'EMAIL_ADDRESS';
   ```

2. Request the deletion. The answer is the date when the account is erased.

   ```sql
   select identity.request_deletion('ACCOUNT_ID');
   ```

From here, it's the same as a deletion in the app: the profile and posts stop showing, every session ends, and the `delete-account` function erases the account after 14 days. Until then, the member can sign in and cancel. For what is erased and what remains, see [Account deletion](data-and-security.md#account-deletion).

If the person doesn't want to wait, end the waiting period. Nobody can cancel after this, and the next daily run erases the account for good:

```sql
update identity.accounts set purge_at = now()
where account_id = 'ACCOUNT_ID' and access_state = 'deletion_pending';
```

Nothing is erased until the `delete-account` function and the Vault secrets are in place.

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

Most warnings and errors also go to Sentry, under **Explore**, **Logs**, where you can search all functions at once. Search for `function:send-push` or `event:run_not_recorded`. A line there has no IDs, and `times` says how often one run wrote it within about a second. Refused callers, visitors' requests, and members' requests that a rule, a missing setting, or a slow answer stopped are only in the Supabase dashboard. When a function breaks, Sentry also shows an error with the file and line, under **Issues**; its message is only in Supabase. The full line, with its IDs, is in the Supabase dashboard at the same time.

To see what makes a function slow, open **Explore**, **Traces** in Sentry. Search for `transaction:send-push` to see its requests, or for `span.op:http.client` to compare the calls that functions make to the database and to other services. The two functions that run each minute, `dispatch-events` and `send-push`, are traced one time in ten. So, on live, is a request that the phone app sends, because the app traces one screen in ten. A call's time ends when its answer starts, so a page that loads slowly after that shows as a gap behind it. A call marked `cancelled` was still going when the function answered.

The phone app sends traces too, once a build has its settings: search for `span.op:navigation`, or for a screen, such as `transaction:"/post/[id]"`. The first screen after the app starts has `span.op:ui.load`, and holds the start as well, up to the moment when that screen is drawn. A trace of a screen that called one of our functions also shows what that function did.

The phone app's crash reports go to Sentry once a build has its settings. See [Error reporting](integrations.md#error-reporting).

## Settings

Limits and switches are rows in `kernel.config`. To see them, use this query:

```sql
select key, value from kernel.config order by key;
```

Most new values take effect without a new app version. The exceptions are `content.max_photos`, `media.max_bytes`, `actors.claim_max_photos`, `events.max_days_ahead`, and `events.max_length_days`. The app has its own copy of these limits, so change both. Some examples are the daily feedback limit and how often outside feeds are read. A new waiting time for account deletion applies only to requests made after the change.

If you raise a limit on photos, posts, or page claims, also raise `moderation.limit_photo_new`, `moderation.limit_photo_standard`, and `moderation.limit_photo_low`, the number of photos an account can upload in a day.

The table refuses a value of another kind, such as text where there was a number, and a time zone that isn't spelt as `pg_timezone_names` lists it, such as `America/Chicago`. The error is `kv:invalid`, its detail says what is wrong, and the setting stays as it was. Text can be emptied to `null` and set again. A new row isn't checked for its kind, so if a setting ever holds the wrong kind, delete the row and insert it again with the right one.

Limits for health checks are in `ops.expectations`. Change those with a migration.

## Add a job, a queue, or a sync

A pull request that adds background work must also make it visible:

1. Record each run in `kernel.job_runs`. A queue doesn't need this step.
2. Add a row to `ops.expectations` with the limits, the level, the owner, and a runbook page.
3. Add the check to the table in `docs/runbook/README.md`. If no page fits, write one.

Tests fail if a scheduled job has no row in `ops.expectations`.

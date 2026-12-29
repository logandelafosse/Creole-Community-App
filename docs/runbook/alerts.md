# Alerts

Check `job_health_watch`. Owner: Logan. Level: ticket. Warn when `health-watch` has not run for 15 minutes, fail at 30 minutes or after 3 failed runs in a row.

## What it means

Every 5 minutes `kv-health-watch` calls the `health-watch` function. It reads the open alerts (`api.health_alerts()`) and tells each channel what is due:

| Alert | Where it goes |
| --- | --- |
| A page-level check fails | The phone, through ntfy, at the highest priority; and Sentry, by mail |
| A ticket-level check fails | Sentry, by mail. When Sentry is off or refuses it: the phone, without a sound |
| It still fails | Again after 4 hours for a page, 24 hours for a ticket (`ops.alert_repeat_page_hours`, `ops.alert_repeat_ticket_hours`). Sentry groups repeats in one issue, so they send no new mail. A check that passes, or stops failing for a day, and then fails again is a new alert everywhere |
| It passes again | The phone, once, if the phone was told of that failure. Not if ntfy refuses the message until the check has failed again. Sentry sends no mail for it |

A `warn` sends nothing. It clears or becomes a `fail`; until then `select * from api.health_checks();` shows it. An alert holds check names, codes and counts, never member data. `ops.alerts` has a row for each failing check, with when each channel last took it (`phone_at`, `mail_at`).

If this check fails, alerts may not be arriving. `health-watch` can't report that it has stopped, so two others do: Sentry's cron monitor `health-watch` (no check-in for about 10 minutes), and any outside check of the public `health` function, which answers 503 with `watch_late` when no run has ended well for 30 minutes.

## The dashboard and Sentry's own alerts

The dashboard "Nouzòt: does it work?" in Sentry shows what robots and members tried, the background goals against their targets, failing health checks, errors, crashes and open problems. It, and these monitors, come from `tools/sentry/definition.mjs`. Change that file in a pull request, then run the `sentry` job ([Hosted jobs](../agents/hosted-jobs.md)). A change made by hand in Sentry is put back by the next run.

| Monitor | It opens a problem, and sends mail, when | What to do |
| --- | --- | --- |
| Background work is late | More than 2 notices, reminders or screenings were late or missed in a day | [SLO report](slo-report.md) says which, then [outbox lag](outbox-lag.md) or [cron job failure](job-failure.md) |
| Members have trouble (one monitor for each of the twelve stories) | One story failed 3 times or more in a day on members' phones | The dashboard's "Members: tries that failed" has the code. If the robots fail at the same thing, start with [their page](robot-check.md). If only members do, look for one app version or phone system: a new build, or a slow network when the code is `timeout`. One person who tries three times is enough to open it, so a single day can be one bad connection |
| The server does not answer | The public `health` address failed 3 times in a row, once an hour | [First checks](#first-checks), step 4 |

The free plan has 20 monitors for numbers, and one for an address. That one checks dev until launch.

## First checks

1. The last runs: `select started_at, status, stats, error from kernel.job_runs where job = 'health-watch' order by id desc limit 5;`. `stats` counts the failing checks, what the phone and mail took in that run, how many channels are on, and whether Sentry took the run's numbers (`metrics`, 1 or 0; [SLO report](slo-report.md)). Numbers that aren't taken don't fail a run.
2. `error` names the channel and the code: `no_channel` (neither secret is set), `phone:http_429` (ntfy's limit), `phone:http_403` (the topic is reserved by someone, or the token is wrong), `mail:bad_dsn` (the DSN is not a DSN), `mail:http_403` or `check_in:http_403` (Sentry refused the key), `mark:...` (the database; until it works, the same alert can come every 5 minutes).
3. No runs at all: the Vault secrets or the function are missing. See [cron job failure](job-failure.md), step 3.
4. The public address: `https://<project ref>.supabase.co/functions/v1/health` answers `{"ok":true,"value":{"watch":"ok",...}}`. `off` means `health-watch` has not run on that project, ever or in the last 90 days.

## Fix

- Send a test to every channel, from the SQL editor: `select ops.health_watch_tick(true);`. The answer is in `select status_code, content from net._http_response order by id desc limit 1;` a few seconds later, one word per channel (`ok`, `off`, or a code). A test does not touch real alerts. It also writes one warning, `health-watch: test_warning`, which shows in Sentry's logs within a minute.
- `phone:http_429`: ntfy's public server counts messages without a token by the sender's IP address, which hosted functions share with other projects. Make a free ntfy account, make an access token, and set it as `KV_NTFY_TOKEN`.
- A wrong secret: set it again ([setup](#turning-alerts-on)). The next run reads it.
- What a channel refused is sent to it again by the next run; there is nothing to replay.

To silence one check while you work on it, set `watched = false` on its `ops.expectations` row, and set it back after. That closes its alert without telling anyone.

## Turning alerts on

Per hosted project, dev first. All of it works from a phone's browser. Secret values go only where this list says, never in chat or the repo.

1. Run the `migrate` job and then the `functions` job ([Run the steps from GitHub](../deployment.md#run-the-steps-from-github)).
2. In the Supabase dashboard, Edge Functions, Secrets: `KV_ENVIRONMENT`, `dev` or `prod`, which is shown in every alert.
3. The phone: install the ntfy app and subscribe to a topic with a long random name (letters, digits, `-` and `_`, up to 64). Anyone who knows the name can read the alerts and send to it, so treat it as a password. Set the same name as `KV_NTFY_TOPIC`. In the app, turn on instant delivery for the topic (without it, Android can hold a message for minutes or hours), and let its highest-priority notification channel through Do Not Disturb.
4. Mail: make a Sentry organization (its data region can't be changed later) and one project. Set its DSN as `KV_SENTRY_DSN`. The first run makes the cron monitor. In the project's settings, turn off the storing of IP addresses.
5. Start the scheduled jobs, last, so that the first runs find their channels: run the `cron-secret` job. It makes the secret, stores it as `KV_CRON_SECRET` and in Vault with the functions' address, and restarts the clock for jobs that never ran, so that they don't all fail at once. This turns on every scheduled function, not only the alerts. On dev it was done on 2026-12-27.
6. Send a test (above). Each channel should say `ok`, and the alert should reach the phone and the mail.

Sentry's free plan has one cron monitor. When prod is on, mute the monitor's `dev` environment. Unsetting `KV_SENTRY_DSN` on dev works too, but dev then sends Sentry no numbers, log lines or errors either.

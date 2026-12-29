# SLO report

Owner: Logan. Read it with the weekly report, or when a check fires and you want the trend.

```sql
select * from api.sli_report();                   -- the 28 days ending yesterday
select * from api.sli_report(7);                  -- the last 7 days
select * from api.sli_report(28, '2027-03-31');   -- 28 days ending on that day
```

Days follow `identity.day_time_zone` (America/Chicago). Each morning at 07:10 UTC the cron job `kv-ops-sli-daily` rolls up the last three complete days into `ops.sli_daily` (good and total counts per SLI and day, nothing else), so a missed run is filled in by the next one. Its health check is `job_ops_sli_daily` ([cron job failure](job-failure.md)). To fill a day by hand from the SQL editor: `select ops.roll_up_sli('2027-03-31');` (safe to run again). Only do this for the last 89 days: delivered events are deleted after that (`kernel.events_keep_days`), so an older day would be overwritten with counts that are too low.

| SLI | Good / total | Target |
| --- | --- | --- |
| `outbox_fresh` | Events delivered within 120 s of creation / events created that day (an event not delivered yet counts as late) | 99% |
| `screening_timely` | Posts written that day that passed or were flagged within 5 minutes of the last write / posts written, without deleted posts and posts with nothing to screen. An edit still waiting for its screening counts as late | 99% |
| `reminders_on_time` | Event reminders sent within 10 minutes of when they could first be sent / reminders due that day. That is the due time, or later when the event was made, first answered or changed inside the hour before it starts | 99% |

`days_rolled_up` counts the days in the window that have a row, including days with no events.

**Small numbers.** `pct` and `meets` are shown only when the window holds at least 200 events (`ops.slis.min_events`). Below that, read `good` and `total`: "2 late in 87" says more than a percentage.

**Screening off.** On a day when a sweep found no provider key (screening off), posts wait for a moderator by design, so that day has no `screening_timely` row.

**In Sentry.** The first `health-watch` run after the roll-up sends each new row to Sentry as two counters, `goal.good` and `goal.total`, with the word `goal` for the SLI and the environment. They arrive the morning after the day they count. The success rate is the sum of `goal.good` divided by the sum of `goal.total`. The same function sends the gauge `health.failing`, how many checks fail, every 5 minutes. Sentry keeps them 30 days; this report stays the long record.

Sentry can't replace a number, so each row is sent once, and `ops.sli_daily.sent_at` says when. If a later roll-up changes a count (a post edited two days later moves to its new day), this report is right and Sentry keeps the first number. When Sentry plainly refuses the numbers (a 4xx answer), the next run sends them again, for up to three days. After any other trouble (no answer, a 5xx, more than 12 seconds in all, or a function that stopped halfway) it doesn't, since Sentry may have counted them, so that day can be missing there. To see how many recent runs sent theirs:

```sql
select stats ->> 'metrics' as sent, count(*) from kernel.job_runs
where job = 'health-watch' and started_at > now() - interval '1 day' group by 1;
```

What may be sent is a fixed list, `METRICS` in `supabase/functions/_shared/sentry.ts`. A new SLI goes in `ops.slis` and in that list; until then its numbers stay here, the run says `metrics: 0`, and the function's log says `metrics_not_listed`. Days passed over this way are not sent later.

**What members come to do.** `robot-check` sends Sentry one `story` for each thing a robot tried, with the words `story`, `outcome` (`worked`, `failed` or `refused`), `code` and `source`, and `story.time`, how many milliseconds it took when it worked. The success rate is worked divided by worked and failed; a refused try, such as one over a daily limit, counts neither way. The three quick stories are tried at the pace set. The seven that write (`post`, `photo`, `comment`, `message`, `going`, `report`, `join_group`) are tried once a day and after an update, too few for a rate, so the dashboard counts their good tries, and shows what failed. When signing in fails, nothing else is tried, so there is no number for that time. When the server gives no answer at all, that counts as a failed `sign_in`. When the database itself is down, nothing calls the robots and there is a gap; Sentry's hourly check of the server and the monitor of `health-watch` are there for that. These are only in Sentry. The runs themselves are in `kernel.job_runs` ([Robots](robot-check.md)).

**The same, on members' phones.** The phone app counts its own tries of twelve stories, with `source` set to `member`: the ten above, `join` (entering a join code) and `delete_account`. The dashboard keeps them apart from the robots'. `apps/mobile/src/stories.ts` says which call ends which story, and what each code counts as:

- `worked`: the server did it.
- `failed`: a fault, or something that could be one. It includes `timeout`, which can also be a slow phone network.
- `refused`: a rule said no, such as `rate_limited` or a wrong sign-in code. One exception: a sign-in code that couldn't be sent has failed, and with `rate_limited` it's most often the project's own limit on mails, so that nobody can sign in. Someone who types the same address twice within a minute gets it too.
- Not counted: a try with no connection, since it says nothing about the app; the same failure again within 10 seconds, so four photos that fail together are one failed try while four that arrive are four good ones; what fails before the server is asked, such as a photo the phone can't read, or a Google or Apple sign-in stopped in the browser; the web app; local development; a build without `EXPO_PUBLIC_SENTRY_DSN`; and some made just before someone closes the app, since the counts leave every 5 seconds.

`story.time` is measured from the last call's request to its answer, and for a photo from its first file. Signing in is the checking of the code, not the wait for the mail. A `photo` is any picture: for a post, a profile, a group, a claim or feedback.

**Not counted yet.** Push sent and Expo receipts (need `notifications.push_log`), sync runs (`sync-sources` does not record runs yet), and how long the app takes to open. Daily figures are kept 13 months (`ops.sli_daily_keep_months`); the `kv-ops-prune` job deletes older days each morning.

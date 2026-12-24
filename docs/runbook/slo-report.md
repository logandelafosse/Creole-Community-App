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

**Not counted yet.** Push sent and Expo receipts (need `notifications.push_log`), sync runs (`sync-sources` does not record runs yet), and everything measured on devices or by the probe. Daily figures are kept 13 months (`ops.sli_daily_keep_months`); the `kv-ops-prune` job deletes older days each morning.

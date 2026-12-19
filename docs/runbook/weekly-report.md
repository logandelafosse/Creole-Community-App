# Weekly report

Owner: Logan. Read it each Monday.

```sql
select * from api.weekly_report();            -- last full week (Monday to Sunday)
select * from api.weekly_report('2027-03-01'); -- the week that starts on that Monday
```

Weeks follow `identity.day_time_zone` (America/Chicago). The report counts ids, states, tags and timestamps only; it never reads post, comment or message text (pgTAP 099 checks the columns it depends on).

| Measure | `value` | `total` |
| --- | --- | --- |
| `active_members` | Members who opened the app on at least one day that week (`identity.active_days`) | |
| `new_members` | Accounts made that week that are now past the gate (active or suspended) | |
| `member_posts` | Of those posts, the ones tagged Kouri-Vini | Posts by members that week (not deleted; source items left out) |
| `cases_closed_within_24h` | Of those cases, the ones closed within 24 hours | Moderation cases opened that week |

These four are provisional. The PRD's four success measures are not in the repo or the plan files, so these were chosen from what the stories ask for (active members, growth, Kouri-Vini use, the 24-hour moderation goal). Confirm or replace them; changing a measure is one new migration that replaces `ops.weekly_report`.

Small numbers: with tens of members, a week's change of a few counts means little. Compare over several weeks.

Delivery: nothing sends this report yet. The planned weekly digest (monitoring plan, M15) would mail it with the other weekly figures.

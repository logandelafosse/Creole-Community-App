# A robot can't do what a member does

Checks `job_robot_leak` (level page), and `job_robot_sign_in`, `job_robot_home`, `job_robot_block`, `job_robot_post`, `job_robot_photo`, `job_robot_comment`, `job_robot_message`, `job_robot_going`, `job_robot_report` and `job_robot_join_group` (level ticket). Owner: Logan. `job_robot_leak` fails the first time. The others fail after 2 failed tries in a row; the second comes about 5 minutes after the first. Each also fails when it isn't tried any more: signing in after 50 minutes, Home, the block and the leak after 2 hours 50 minutes (at a run every 15 minutes), and the seven that write after 50 hours. A run that was cut off and didn't get a second try in time shows as `stuck_run`, until the next one ends.

## What it means

The `kv-robot-check` cron job calls the `robot-check` function every 15 minutes, or at the pace you set ([Changing the pace](#changing-the-pace)). Our [robots](../architecture.md#robots) try what members do, the way the app does it. Signing in, Home and the block are quick and go with every run. The seven that write go once a day, and [right after an update](#after-an-update). The check that fails names what broke, so take it as "members can't do this either" until you know better.

| Check | What the robots try | `job_runs` name |
| --- | --- | --- |
| `job_robot_sign_in` | Two robots sign in, and the app would let them in. When this fails, nothing else is tried | `robot-sign-in` |
| `job_robot_home` | A robot loads Home, and Home isn't empty when a member has posted | `robot-home` |
| `job_robot_block` | A robot blocks another, neither sees the other after, and the block is undone | `robot-block` |
| `job_robot_post` | A robot posts in the robots' group, another sees it, and it is gone once deleted | `robot-post` |
| `job_robot_photo` | The same with a photo: it is uploaded, and the other robot opens it | `robot-photo` |
| `job_robot_comment` | A robot comments on the post that stays, the other sees it, and it is deleted | `robot-comment` |
| `job_robot_message` | A robot sends another a message, and it arrives | `robot-message` |
| `job_robot_going` | A robot makes an event for the group, another says that it goes, and the first sees one person going. The event is cancelled after | `robot-going` |
| `job_robot_report` | A robot reports another's post, and the robot that runs the group finds the report and hides the post | `robot-report` |
| `job_robot_join_group` | A robot leaves the robots' group and asks to come back, and the one that runs the group lets it in | `robot-join-group` |
| `job_robot_leak` | Only the middle of the block check: what still showed although one blocked the other | `robot-leak` |

A story that takes longer than 30 seconds has failed. A try over a daily limit is `rate_limited`: Sentry counts it as refused, neither good nor bad, but the check does fail on it, because a limit that is too low stops members too. Mails from the sign-in code aren't tried: the robots sign in with a one-time code that the server makes for them.

## First checks

1. The last runs: `select job, started_at, status, error, stats from kernel.job_runs where job like 'robot-%' order by id desc limit 12;`. `error` is the step and the code, such as `load:forbidden`. `timeout` alone means that the whole story took more than 30 seconds.
   - `setup:...`: the robots couldn't be made or read; `robots_missing` means that one or two of them were deleted. With `network`, `timeout` or `unknown`, the server didn't answer, or not with sense, so members probably can't get in either: try it on a phone. With another code, nothing is known about members.
   - `reader:...` and `writer:...`: that robot couldn't sign in. `rate_limited` is Supabase Auth's limit on token verifications, `gate:not_active` means that someone suspended or deleted a robot, and `forbidden` means that an account on the list isn't one of ours.
   - `load:empty`: Home answered with no posts, though a member has posted.
   - `before:not_seen`: the two didn't see each other before the block, so it was not tried. The post that stays in the robots' group may be hidden or held.
   - `clean:...`, `post:...` and `block:...`: the reader couldn't clear an old block, the writer couldn't make the post that stays, or the block itself was refused.
   - `check:...`: after the block, a look at the profiles or the post got no answer.
   - `check:leak`: see `robot-leak`, whose `error` lists what still showed: `writer` or `reader` (the profile), or `post`. `retried` 0 in `stats` means that there was no time for a second look, so if someone had started a run by hand at the same moment, it may be a false alarm.
   - `undo:...`: the block couldn't be taken back. The next run tries again.
   - For the seven that write: `upload:...` is the photo's way to Storage, `make:...`, `open:...` and `send:...` the writing itself, and `delete:...` the deleting. `see:not_seen` and `open:not_seen` mean that it was saved but the other robot can't see it, and `delete:still_seen` that it can after the deleting. A run started by hand at the same moment as another can cause a `not_seen`, or `leave:still_seen` for joining: try once more.
   - `keeper:...`: the robot that runs the group couldn't sign in. `go:...` is saying that one goes, `cancel:...` the cancelling, `report:...` the report itself, and `hide:...` the deciding. `leave:...`, `ask:...` and `let_in:...` are the steps of joining, and `in:not_seen` means that the robot was let in and still isn't a member. A robot that is left outside is put back by the next run.
2. `unknown` can mean that our own code broke. Then Sentry has an error of `robot-check` with the file and line, and the function's log has `handler_threw`.
3. The function's log says `robots_not_made` with `left` above 0: that many new accounts could be neither listed nor deleted. After `setup:timeout` there may be some too, with no line in the log. No member sees them. Find them with `select id, created_at from auth.users where email like 'robot-%@robots.invalid' and id not in (select account_id from identity.robots);` and delete them in the dashboard.
4. No runs at all: [cron job failure](job-failure.md), step 3.
5. Sign in on a phone and try the same thing.

## Fix

- `job_robot_leak` with `since_last_run`: nothing leaked. The block isn't tried any more, most often because signing in fails, so start with that check.
- A leak: blocking doesn't protect members now. Look at what changed last in `graph.blocked_between`, `content.visible_to` or `api.actor_view`, and take it back.
- Home or blocking fails with `forbidden` or `unknown`: the last migration is the first suspect, then the project's Postgres logs.
- `make:rate_limited` after many tries by hand: a robot may post 10 times a day, and each full try takes 3. It passes by itself. Otherwise look at the limits in `kernel.config`.
- One of the seven that write fails: the last migration that touched what it calls is the first suspect (`supabase/functions/robot-check/adapter.ts` has the names, such as `create_post`, `send` or `join`). For a photo, look at the rules on `storage.objects` too.
- To stop the robots while you work, or for good: `select ops.robots_every(0);`. That also ends their alerts, so look at the runs you need first. `select ops.robots_every(15);` starts them again. It also clears the robots' old runs, so that nothing from before the break sends an alert.
- To replace the robots, delete the three accounts of `identity.robots` in the Supabase dashboard, under Authentication. The next run makes new ones.

## After an update

Right after a migration or a function goes to a project, have the robots try what it touched:

```sql
select ops.robots_try(array['post', 'photo', 'comment', 'message', 'going', 'report', 'join_group']);
```

Name only the ones you need. Signing in, Home and the block always go first. A minute later, step 1 of the first checks shows how each went, and Sentry has the numbers. It answers `kv:invalid` for a name that isn't a story, and while the robots are off.

Run the `functions` job right after `migrate`. In between, an old function may not know what the database asks for, and the robots' runs fail.

What the robots write is in English, says that it is a check, and is seen by robots only. Posts and comments are deleted within the run. Messages, events, and what a broken run left behind, are cleared away by the next run that writes, once they are 20 hours old. Reports that were decided stay, as all do, and no moderator sees them. `robots_not_tidied` in the function's log means that this failed.

## Changing the pace

`select ops.robots_every(60);` makes it once an hour. Any number of minutes from 5 to 1440 works, in steps of 5, and 0 turns the robots off. The time after which missing runs alert moves with it: 3 paces and 5 minutes for signing in, and 2 hours more for Home, the block and the leak. The seven that write stay at once a day. When you make the robots faster, a check can fail once until the next run.

The more members use the app, the more their own use tells us, and the slower the robots can go. A slower pace means that you hear of a break later, at most one pace and about 7 minutes. After a story's first failure the next try comes 5 minutes later at any pace, and 5 to 10 minutes after a run that was cut off. While signing in fails, a story that failed once before can keep the tries at every 5 minutes. To try again right after a fix, turn the robots off and on.

## Turning the robots on

Off on every project until this is done. The project needs its scheduled jobs on ([Alerts](alerts.md#turning-alerts-on)).

1. Run the `migrate` job, then the `functions` job.
2. In the SQL editor: `select ops.robots_every(15);`. The first run makes the robots.
3. Seven minutes later, step 1 of the first checks shows `ok` for all of them, and Sentry's dashboard shows the first numbers ([SLO report](slo-report.md)).

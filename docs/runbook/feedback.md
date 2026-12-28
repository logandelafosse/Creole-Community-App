# Feedback not sent

Check `feedback_unsent`. Owner: Logan. Level: ticket. Warn when an item has waited 10 minutes, fail at 1 hour.

This page also covers the feedback flow's other owner tasks: resending or clearing a stuck item, rotating the GitHub App key, turning the flow off, screenshot links and reply addresses, the prune job, erasing a deleted account's feedback (check `feedback_unerased`), and copying a bug to the public repo. Every step on this page is Logan's: it needs the Supabase dashboard, a database URL, function secrets or the private repo, and an item can name a member. An agent may deploy the functions ([Hosted jobs](../agents/hosted-jobs.md)), and nothing else here. Setting the flow up the first time is in [Turning on feedback](../agents/session-facts.md#turning-on-feedback-needs-logan-not-done-yet).

## What it means

A member or a visitor sent a problem or an idea. The `send-feedback` function admitted it (a row in `feedback.submissions`, state `pending`, with its reference) but has not recorded an issue for it in the private repo. The check reports the age of the oldest pending item and how many are past 10 minutes.

An item stays pending when:

- GitHub refused the call, was down, or timed out. The member saw "It didn't go through". The item is still on their phone: they can press Try again, or Save for later, which keeps it under Your feedback.
- GitHub made the issue but recording it in the database failed (`feedback_not_recorded` in the logs). The issue exists; the row doesn't know its number yet. The function still answered the app with the reference, so the member's phone shows the item as sent and won't offer it again: only recording it by hand clears it.
- The phone went offline or the app closed mid-send.

**The app never sends again on its own.** A waiting item is sent only when the member presses Send to the team or Try again. When items are waiting and the app comes to the foreground online, it asks once each time it comes back to the foreground ("Send your saved feedback?"); Not now changes nothing until the next time. So a stuck item clears only if the member chooses to send it again, or if you clear it here. When they send it again unchanged, the same item key brings back the same row and reference, and the function first looks for an issue already made for that reference, so a resend never makes a second issue. That holds only while the item is unchanged: if the member edits it after a send got past admission, the app gives it a new key, so the next send is a new item with a new reference, and the old pending row stays and keeps `feedback_unsent` failing until you [clear it](#clear-an-item-that-wont-come-back). A second send of the same item within 60 seconds of the last is refused as busy, and the app says to try again.

The member's text is not in the database: it exists only on their phone and, once sent, in the private repo. Nothing on the server can resend it.

## First checks

1. From the SQL editor: `select submission_id, reference, kind, attempts, created_at, attempted_at from feedback.submissions where state = 'pending' order by created_at limit 20;` Many attempts on one item points at GitHub; many items at once points at the function or its secrets.
2. The function's logs in the Supabase dashboard (Edge Functions, `send-feedback`). Log lines carry IDs and codes only, never text:
   - `feedback_github_failed` with `provider_config` (logged as an error): GitHub refused the call (401, 403, 404, 410 or 422). The App key, its install, its permission or `KV_FEEDBACK_REPO` is wrong.
   - `feedback_github_failed` with `provider_unavailable`, `timeout` or `network`: GitHub was down, slow or rate-limited.
   - `feedback_not_recorded`: the issue was made but its number was not saved.
3. Is feedback on? `select key, value from kernel.config where key in ('feedback.enabled', 'feedback.visitor_enabled');`
4. Look in the private repo for the reference: issue titles start `Feedback <reference>`.

## Fix

**GitHub refused the call (`provider_config`).** Check that the App is still installed on the private repo with Issues read and write, that `KV_FEEDBACK_REPO` names that repo, and the key ([Rotate the GitHub App key](#rotate-the-github-app-key) below). Until it is fixed, you can stop new items ([Turn the flow off](#turn-the-flow-off-without-a-release)).

**GitHub was down or slow.** Nothing to fix on the server. The item waits on the member's phone and goes only when the member presses Send again; you can't send it for them. If it has not come back after a few days, [clear it](#clear-an-item-that-wont-come-back).

**The issue exists but the row is pending (`feedback_not_recorded`).** Find the issue's number in the private repo (its title holds the reference), then record it by hand in the SQL editor:

```sql
select api.record_feedback_issue('<submission_id>', <issue number>);
```

The check clears at its next read. The member won't send it again: the function answered their phone with the reference, so the app shows it as sent. Recording it by hand is how this row clears.

### Clear an item that won't come back

A pending item that its member deleted from their phone, or never sends again, keeps the check failing. Once you have decided it won't come (for example after 7 days), delete its row:

```sql
delete from feedback.submissions where reference = '<reference>' and state = 'pending';
```

Only a pending row: never delete a sent one, or its reference stops resolving. Deleting a member's row queues its erasure ([below](#erasing-feedback-when-an-account-is-deleted)): `feedback-erase` looks the reference up in the private repo and, finding no issue, records `not_filed`. If you find the item's issue there, record its number instead of deleting the row (above), or the eraser blanks it. The row's screenshots become unused and `media-cleanup` removes them at its next daily run (09:30 UTC): `media.orphan_grace_hours` (24) counts from when they were uploaded, not from the delete, so for an item cleared after days it has long passed. If the member sends it later after all, it is a new item with a new reference, counted against that day's limit.

## Turn the flow off without a release

Each switch is a `kernel.config` value that the app reads when its feedback screens and Settings rows load and the function reads on each send; no build is needed. In the SQL editor:

- Everyone: `update kernel.config set value = 'false', updated_at = now() where key = 'feedback.enabled';` The Settings row says "Not available right now", a member's item is kept under Your feedback, and the function answers `feedback_off`.
- Visitors only (the "Trouble signing in? Tell the team" link): the same with `feedback.visitor_enabled`. The link is hidden and the function refuses visitors.
- Screenshots only: the same with `feedback.screenshots_enabled`.
- Member codes only: the same with `feedback.attach_member_code`. No code is made, shown or sent: the review screen drops its "Member code" row and the line under it, and new issues say `Member code: not attached`. Codes already made stay in `feedback.member_codes`.

Set the value back to `'true'` to turn it on again. Members' waiting items stay on their phones and are offered again, with the usual question first.

## Rotate the GitHub App key

Do this when the key may have leaked, when GitHub refuses it, and once a year. Values never go in the repo, logs or chat ([Rotating secrets](rotate-secrets.md)).

Which log line means what: a key GitHub refuses shows as `feedback_github_failed` with `provider_config`, status 401, step `token`. Reason `bad_key` is different: the function could not read the secret as a PKCS #8 key at all, usually because the conversion in step 2 was skipped or the value was cut off; set it again from the converted file.

1. GitHub, Settings, Developer settings, GitHub Apps, the feedback App, Private keys: Generate a private key. It downloads a `.pem` file in PKCS #1 form.
2. Convert it to PKCS #8, which the function reads: `openssl pkcs8 -topk8 -nocrypt -in <downloaded>.pem -out feedback-key.pem`.
3. On dev, then prod: `supabase secrets set KV_FEEDBACK_GITHUB_PRIVATE_KEY="$(cat feedback-key.pem)" --project-ref <ref>`.
4. Delete the old key in the App's Private keys list. From here only the new key works, so the test in step 5 shows which key the function holds. Sends fail until it has the new one; members' items wait on their phones.
5. Send one item from a dev build and check that its issue appears; on prod, check that `feedback_unsent` stays passing as items come in. A 401 at step `token` means that project's function still holds the old key: redeploy it, `supabase functions deploy send-feedback --no-verify-jwt --project-ref <ref>`, and send again. [verify] whether a changed secret reaches the function without a redeploy. `bad_key` means the value isn't PKCS #8: redo steps 2 and 3.
6. Delete both `.pem` files from your computer.

The other feedback secrets: `KV_FEEDBACK_GITHUB_APP_ID` and `KV_FEEDBACK_GITHUB_INSTALLATION_ID` change only if the App is made again or reinstalled (the installation ID is the number at the end of the install's settings address). `KV_FEEDBACK_IP_SALT` can be replaced with any new random value (`openssl rand -hex 32`); visitors' per-IP counts then start again for the day.

## Screenshot links

An issue says how many screenshots an item has, never where they are: a Storage path holds the account ID. To see them, on your own computer, in the repo:

```sh
node scripts/feedback/links.mjs --ref 7KQ-4M2 --env prod
```

`--env` is `dev`, `prod` or `local` (a database on this machine, as `scripts/db/bootstrap.mjs` takes it). It reads `SUPABASE_PROD_REF` and `SUPABASE_PROD_DB_URL` (as `scripts/db/migrate.mjs` does), `SUPABASE_PROD_URL` (`https://<prod ref>.supabase.co`, no port) and `SUPABASE_PROD_SERVICE_ROLE_KEY` (the project's service role or secret key, from Project settings, API keys) from your shell or the gitignored `.env.prod`. It refuses a database URL or an API URL for another project before sending the key, and never prints the key or a password. It prints one signed link per screenshot. Each lasts `feedback.screenshot_link_seconds`: 600 seconds when unset, kept between 60 and 3600. No migration sets that key; to change it: `insert into kernel.config (key, value) values ('feedback.screenshot_link_seconds', '300') on conflict (key) do update set value = excluded.value, updated_at = now();`

Anyone with a link can open that screenshot until it expires. Open the links yourself; never paste them, or the images, into an issue, a chat or the public repo. A screenshot may show another member.

## Reply address

When a member turned on "Let the team email me", or a visitor gave an address, the issue has the label `email-ok`. To get the address:

```sh
node scripts/feedback/contact.mjs --ref 7KQ-4M2 --env prod
```

It prints the address, or `not allowed`. It needs the same database values as the links script, and no Storage key. The app sends no email for this flow: write from your own mailbox, only about that item, and never paste the address into an issue or a chat. A visitor's address is cleared after `feedback.reply_email_keep_days` (90); a member's is the account's email, looked up when you run the script.

## Member codes

Each account that sends a problem has one code, `M-` and five characters, in `feedback.member_codes`. It is made the first time the member opens "Check before you send" for a problem (`api.feedback_member_code()`, which shows the member their own code there) or the first time one of their problems is admitted, whichever comes first, and is the same after that. The review screen shows exactly the code the issue will carry. Ideas and visitors carry none. While the read is on its way, or if it fails, the row says "Added when you send"; the issue still gets the code.

To find the account behind a code, in the SQL editor: `select account_id from feedback.member_codes where code = 'M-7F3A9';` Nothing in GitHub or the app does this. `api.feedback_member_code()` is listed under `write_listed` in `supabase/invariant_exemptions.sql` (it may make the row; no `moderation.admit`, so a suspended member or one at the gate still gets their code); an under-age account is refused.

## Cleanup each day

`kv-feedback-prune` runs `feedback.prune_tick()` at 09:20 UTC and records its run as `feedback_prune` (check `job_feedback_prune`, see [cron job failure](job-failure.md)). It clears visitors' reply addresses after `feedback.reply_email_keep_days` (90), IP hashes after 2 days, and screenshot lists after `feedback.screenshot_keep_days` (180; the files then become unused and `media-cleanup` removes them that morning), and deletes items after `feedback.keep_days` (365). After that a reference no longer resolves, and the scripts above say no item has it. A length under 1 day counts as 1. Each run's counts are in its `stats`: `select stats from kernel.job_runs where job = 'feedback_prune' order by id desc limit 1;`

A member's item it deletes that has an issue leaves a link in `feedback.issue_links` (account, reference, issue number, admission time; no text), because the issue still holds the member's text: when the account is deleted later, the link is queued for erasure like a live item (below). Links are counted as `issues_linked`. Visitors' items and pending items leave none. It also deletes finished erasures (below) after `feedback.erasure_keep_days` (30); the run's `stats` count them as `erasures_deleted`.

## Erasing feedback when an account is deleted

Check `feedback_unerased`. Owner: Logan. Level: ticket. Warn when an item has waited 26 hours, fail at 2 days. The `feedback-erase` runs themselves are checked by `job_feedback_erase` ([cron job failure](job-failure.md)).

### What it means

The app tells a member that deleting their account erases their content for good when the waiting time ends. For feedback this happens in two steps:

1. The account purge (09:00 UTC, purge step 85) deletes the account's member code, items, links to pruned items and screenshots here. A trigger puts each item and link in `feedback.erasures` as it goes: its reference, its issue number (none for an item that was still pending) and when it was admitted. No account id and no text. The same trigger queues a member's items whenever their rows go another way: an account that `identity.cleanup_pending` removes (a stale invite-step account, or one turned down at approval), an account deleted from the dashboard, or a row you delete by hand. Visitors' rows are never queued.
2. `feedback-erase` (`kv-feedback-erase`, 09:10 and 21:10 UTC) first checks that the private repo has Issues on; if not, it stops and changes nothing. Then it takes batches of up to `feedback.erase_batch` (25) until the queue is empty or 90 seconds have passed, and, for each item, through the GitHub App:
   - finds the issue: by its number, or, for an item that was still pending (its issue may exist without its number being recorded), by the reference, as `send-feedback` does on a retry. None found: the item never reached the repo (`not_filed`).
   - checks that the issue is that item's (its title starts `Feedback <reference> ·`, or the app's section names the reference). If not, or if the number is a pull request's, it changes nothing and records `mismatch`.
   - replaces the title with `Feedback <reference> · erased` and the body with a fixed line saying that the member deleted their account and what they wrote was erased; takes off the labels `email-ok`, `has-screenshots` and `needs-triage` and keeps the rest (`feedback`, `kind:*`, `area:*`, `platform:*`, `crash` and your own carry no member text); closes it as not planned and locks it (unless it is locked already).
   - records `erased`, or `gone` when GitHub answers 404 or 410 for the number and a look-up by the reference finds no issue either (the issue was deleted). When the look-up finds the issue under another number, it erases that one.

   It sends its edits at least a second apart, one at a time, as GitHub asks of clients that make many writes (GitHub also caps content writes at about 80 a minute and 500 an hour; a run makes at most about 90). The 21:10 run picks up whatever the morning run could not finish, so an outage delays an erasure by half a day.

The check fails when an item is still not erased 2 days after it was queued: the runs failed or GitHub kept refusing. Visitors' items have no account, so no account deletion erases them; they are kept like every item (`feedback.keep_days`, and the issues until you decide, PRD section 7 item 6).

**What the App cannot erase.** It has Issues read and write and nothing more, which is enough to edit, close and lock an issue but not to delete one or its history:

- **Edit history.** GitHub keeps every earlier version of the title and body. Anyone who can read the private repo (you, and the App) can open them from the issue's "edited" menu. The member's words stay there until you remove them: on the issue, open "edited", pick each earlier version, and choose "Delete revision from history" (GitHub documents this for comments; [verify] that the issue's own body offers it too). The timeline also shows each old title ("changed the title"); those hold only the reference, the kind and the area. Or delete the whole issue (the issue's page, Delete issue; on a repo under your personal account only you can). Deleting is permanent, and the run then counts the issue as `gone` if it comes back to it. Do one of the two for each erased issue; filter the repo's closed issues by title `erased`. Giving the App more permission (administration) so it could delete issues itself is your call; it is not set up.
- **Comments.** The App writes none, so it erases none. A comment you or an agent wrote that quotes the member (a triage note) is yours to edit or delete. The link comment from "Copying a bug to the public repo" holds no member text and can stay.
- **Email notifications.** If GitHub emailed you new issues from the private repo, those emails hold the text. Delete them, or turn off email for the repo (Watch, Custom) so new items stop arriving by mail.
- **Issues turned off.** GitHub answers 410 for every issue in a repo whose Issues are turned off. The run checks the repo first and stops, changing nothing, with the error `repo:provider_config:issues_off`; turn Issues back on and the next run goes on.

### First checks

1. From the SQL editor: `select erasure_id, issue_number, attempts, attempted_at, last_error, queued_at from feedback.erasures where done_at is null order by queued_at limit 20;` `last_error` holds a code and GitHub's status, never text.
2. The last runs: `select status, stats, error from kernel.job_runs where job = 'feedback-erase' order by id desc limit 5;` `stats` counts `taken`, `erased`, `gone`, `not_filed`, `failed`, `left` (taken but not tried, because the run stopped at the first failure or the repo check, or ran out of time) and `not_recorded`. An `error` starting `repo:` means the repo check stopped the run before any item: `repo:provider_config:issues_off` (Issues are off), or a code and status as below. `attempts` on a row counts the tries recorded for it; a row taken but never tried is not counted. `"configured": false` means the GitHub secrets are not set, and nothing is taken.
3. The function's logs (Edge Functions, `feedback-erase`): `feedback_erased` (erasure id and outcome), `feedback_erase_failed` (erasure id, code, status, step), `feedback_erase_stopped` (the repo check), `feedback_erasure_not_recorded`. Ids and codes only, never the reference or the text.

### Fix

- **`provider_config` at step `token` (401, 403, 404 or 422).** The App key, its install or `KV_FEEDBACK_REPO` is wrong, as for `send-feedback` above ([Rotate the GitHub App key](#rotate-the-github-app-key)). Each run stops at the first such failure and leaves the rest for the next day.
- **`provider_unavailable`, `timeout`, `network`.** GitHub was down or slow; the next run (twice a day) tries again. To run it now: `select feedback.erase_tick();` (it needs the Vault secrets, like every scheduled function), or call the function with the service role key. Each run leases the rows it takes for 10 minutes, so running it again within 10 minutes of the last run skips those rows (they show `attempted_at` in the last 10 minutes); wait, or run it after 10 minutes.
- **`provider_unavailable` with no status (a pending item, or a number GitHub answered 404 for).** The look-up by reference read three full pages of issues without finding it. Only that item fails; the run goes on with the rest. Find the issue in the private repo by its reference, and give the row its number: `update feedback.erasures set issue_number = <number> where erasure_id = <id>;` If there is no such issue, finish the row: `select api.record_feedback_erasure(<id>, 'not_filed', null);`
- **`mismatch`.** The number recorded for the item (usually one recorded by hand with `api.record_feedback_issue`) belongs to another issue. Nothing was changed. Find the item's own issue by its reference and correct the number as above; never point a row at an issue whose title or app section names another reference.
- **`provider_config` at step `read`, `update` or `lock` (401, 403, 422, or 301 for an issue moved to another repo).** GitHub refused that issue; open it to see why. A moved issue is not followed: erase it by hand where it now is, then finish the row with `select api.record_feedback_erasure(<id>, 'erased', null);`. Otherwise, once it is fixed, the next run edits it again; every step is safe to repeat.

An erased issue's row is kept 30 days (`feedback.erasure_keep_days`) after it finished, then the prune job deletes it.

## Copying a bug to the public repo

The private repo holds members' own words. When an item there is a real bug in the app, it gets a public issue so it can be fixed in the open. A security flaw doesn't, until its fix is out (`.agents/playbooks/security-fix.md`). Whoever copies it (you, or an agent in a session you start) follows the rule in `docs/agents/issue-tracker.md`:

1. Open a new issue in the public code repo, labelled `bug`.
2. Write the description fresh: what goes wrong, the steps to see it, the app version and platform. Leave out the member's text (not even a quote), the member code, the reference, any screenshot or anything read from one, the private issue's number or link, any email address, and anything about another member.
3. On the private issue, add a comment with the public issue's link, so the two are joined in one direction only: private to public.

## Setup

What has to exist before the flow works (the private repo, the App, the labels, the secrets, the deploy) is in [Turning on feedback](../agents/session-facts.md#turning-on-feedback-needs-logan-not-done-yet). The labels come from `node scripts/feedback/labels.mjs --repo <owner/name>`, run once against the private repo (`--dry-run` lists them and sends nothing).

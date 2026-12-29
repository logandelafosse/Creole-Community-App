# Database backup

No check watches this. Owner: Logan. Use this page when data in the database is lost or damaged (a bad migration, a wrong statement in the SQL editor), before a risky change, and to prove that a backup works.

A restore puts the whole database back to the time of the backup. Live is restored only on Logan's word, each time.

## What is kept

Supabase makes the backups. This repo adds none for the database.

| | |
| --- | --- |
| Daily backup | On the Pro plan, one a day, kept for 7 days ([Database backups](https://supabase.com/docs/guides/platform/backups)). Both projects are on Pro ([session facts](../agents/session-facts.md#environments)) |
| Point-in-time recovery | A paid add-on that can go back to within about two minutes, and that replaces the daily backups ([same page](https://supabase.com/docs/guides/platform/backups)). The plan is to use free tools only, so don't count on it |
| A deleted project | Nothing. Its backups go with it, and Supabase can't bring it back ([Deleting your project](https://supabase.com/docs/guides/platform/delete-project)). Never delete dev or live to fix a problem |

The dashboard shows whether the backups are there; no check in this repo does. Look at **Database**, **Backups**, on live, before each release. Once a month is a sensible habit too. Write it down:

| Last checked | Project | Plan | Newest backup (UTC) | Point-in-time recovery | By |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

If the newest backup is more than a day old, or the list is empty, make no risky change until there is a new one. Then write to Supabase support.

## What is lost

| Case | What you lose |
| --- | --- |
| Restore from the newest daily backup | Everything written since that backup: up to about a day. That includes new members, posts, messages, reports and settings. What members deleted since then comes back |
| Restore from an older one | The same, for each day further back |
| The project is deleted | Everything but the code, the photos copied to Backblaze and what other services hold |

A database backup never holds these:

| Not in it | Where it is instead |
| --- | --- |
| Photos and other files | Supabase backs up only the list of files ([Database backups](https://supabase.com/docs/guides/platform/backups)). See [Photo backup](photo-backup.md); claim proof and feedback screenshots have no copy |
| Edge Functions | On `main`. The `functions` job deploys them |
| Function secrets | Nowhere in this repo. The names are in [session facts](../agents/session-facts.md#server-only-secrets-supabase-function-secrets), and [Rotating secrets](rotate-secrets.md) says how to make most of them again |
| Sign-in settings, such as providers, code length, email templates and redirect addresses | [Sign-in setup](../setup/auth.md) lists them |
| The GitHub environments' secrets | [Deployment](../deployment.md#run-the-steps-from-github) lists them |

Vault values, such as `kv_functions_url` and `kv_cron_secret`, are in the backup, encrypted. They can still be read after a restore in the same project, or with Supabase's **Restore to a New Project**. After a copy made by hand they can't, unless the project's key is moved too ([Vault](https://supabase.com/docs/guides/database/vault)).

## Before a risky change

Do this before `migrate` on live, and before any statement in live's SQL editor that changes or deletes many rows.

1. In live's dashboard, open **Database**, **Backups**, and read the time of the newest backup.
2. If it is more than a day old, stop.
3. Write the time in the table above, or in the notes of the release. Everything after it would be lost in a restore.

## Restore

First ask whether you need one. If only a few rows are wrong, correct those: a restore also takes away everything else since the backup. To get deleted rows back, Supabase suggests restoring to a new project and copying them from there ([Restore to a new project](https://supabase.com/docs/guides/platform/clone-project)). That new project costs money, and only Logan makes it. For a copy of live, do steps 2, 3 and 5 under "To a new project" in [Rehearse a restore](#rehearse-a-restore), with live in place of dev: the copy's scheduled jobs start by themselves and call live's functions. On live the `cron-secret` job waits for your approval on GitHub.

An agent doesn't restore a project ([Hosted jobs](../agents/hosted-jobs.md#rules), rule 3). These steps are Logan's.

1. Stop what does the damage. Start no job on the project and no other statement.
2. If the database still answers, save these two lists on your own computer, and nowhere else: not in a chat, an issue, a pull request or a folder that syncs to a cloud drive. The backup doesn't know what changed since, and nothing else lists it:

   ```sql
   select account_id, access_state, purge_at
   from identity.accounts;

   select account_id, role
   from identity.roles;
   ```

   Check that the first list has as many rows as `select count(*) from identity.accounts;`. A list that was cut short is dangerous: an account missing from it reads as erased.

3. In the dashboard, open **Database**, **Backups**. Pick the newest backup from before the damage.
4. Start the restore and confirm. The app doesn't work until it ends, and a larger database takes longer. The dashboard says when it is done ([Database backups](https://supabase.com/docs/guides/platform/backups)).
5. Do every step of the next section. If 09:00 UTC is less than two hours away, do its step 4 first: that is when the daily run erases accounts. If you can choose, don't start a restore then.

Supabase's page also says to drop subscriptions and replication slots first, and to set the passwords of custom roles again afterward. The migrations make none of these. If you made one by hand, do it.

## After a restore

1. **Migrations.** Run the `check` job ([Hosted jobs](../agents/hosted-jobs.md#start-a-github-job)). It compares `supabase_migrations.schema_migrations` with the files on `main`, and runs `verify` when nothing is waiting. Migrations applied since the backup are waiting again.
   - If a migration did the damage, don't run `migrate`: it would do it again. Agree on a fix on `main` first.
   - Otherwise run `migrate`. The functions on the project may already need it.
2. **Health.** Run `select * from api.health_checks();`. A `job_` check can fail at first, because the newest run it knows of is as old as the backup. It should pass after the job's next run. If not, see [cron job failure](job-failure.md).
3. **Scheduled jobs.** Run `select jobname, schedule, active from cron.job order by jobname;` and compare with the [list of jobs](job-failure.md#what-it-means). If `kernel.job_runs` gets no new `dispatch-events` row within a few minutes, run the `cron-secret` job: the secret was perhaps replaced after the backup.
4. **Accounts and roles that changed.** Run the two queries from step 2 of [Restore](#restore) again, and compare with your lists.
   - An account that is `deletion_pending` now and is on your list in another state cancelled its deletion after the backup, and the daily run would erase it for good. Cancel again for each one, before 09:00 UTC, with both statements together: `update identity.accounts set purge_at = now() + interval '1 day' where account_id = '<account id>' and access_state = 'deletion_pending';`, and then `select identity.cancel_deletion('<account id>');`. The second is refused while `purge_at` has passed, so run the first one first.
   - An account that is `deletion_pending` now and isn't on your list was erased since the backup. That is normal, because members wait 14 days and a backup is at most 7 days old. The daily run at 09:00 UTC erases it again once `purge_at` has passed. Check that it is gone the day after its `purge_at` ([purge failure](purge-failure.md)). If you had ended its wait, end it again ([Remove a member](../operations.md#remove-a-member)).
   - An account whose deletion was asked for after the backup is back as a normal account. Request it again for each account that is `deletion_pending` on your list and not now ([Remove a member](../operations.md#remove-a-member)). An account that asked after the backup and that you erased early, by ending its wait, isn't on your list: request that one again too.
   - An account that is `deletion_pending` now and on your list, with a later `purge_at` on your list, asked again after the backup. Give it the later date: `update identity.accounts set purge_at = '<purge_at on your list>' where account_id = '<account id>' and access_state = 'deletion_pending';`.
   - An account that is `age_ineligible` on your list and `pending_age` now could answer the age question again. Close it again: `select identity.advance('<account id>', 'age_minor');`.
   - Suspend again anyone who is `suspended` on your list and not now, and reinstate anyone who is `suspended` now and was `active` on your list ([Moderation duty](moderation-duty.md)). The case that led to a suspension may be gone with the restore.
   - Take the moderator or admin role away again from anyone who has it now and isn't on your list of roles, and give it again to anyone who is on that list and doesn't have it now.
   - With no list, you can't tell who cancelled a deletion, because cancelling is done in the app. Look for deletion requests that reached you by mail, and go by what you remember for the rest.
   - When you are done, delete the lists from your computer.
5. **Photos.** Once no account is past its `purge_at`, [put lost photos back](photo-backup.md#put-lost-photos-back), all its steps.
6. **Settings.** Set again what was changed in `kernel.config` or loaded with the `library` job since the backup. In the dashboard, compare the sign-in settings with [Sign-in setup](../setup/auth.md).
7. **The app.** Sign in, then write and delete a post ([Check a release](../deployment.md#check-a-release)).
8. Tell members which hours were lost, and that what they deleted, blocked or reported in that time has to be done again. Whoever joined in that time has to sign up again, with a new join code if theirs was made since the backup. Hide again what moderators hid since ([Moderation duty](moderation-duty.md)).

If you restored to a new project instead, its address, keys, functions, secrets and sign-in settings are new too. Installed apps still call the old project, so members need a new build ([Deployment](../deployment.md#build-the-mobile-apps)). Follow "If the whole Supabase project is lost" in [Photo backup](photo-backup.md#put-lost-photos-back), and then this list.

## Rehearse a restore

A backup that was never restored is a guess. Rehearse on dev, never on live. A sensible rhythm: once before launch, and then once a year. Agents never create a hosted project, so both ways are Logan's to do.

**On dev itself.** Supabase's page names no charge for this. Dev is down meanwhile, and testers lose what they did since the backup, so tell them first.

1. In the app on dev, write a test post. Wait until **Database**, **Backups** shows a backup newer than the post.
2. Delete the post, and note the time.
3. Do [Restore](#restore) with that backup, and then [After a restore](#after-a-restore).
4. The rehearsal worked if the post is back and the `check` job passes. Write it down below.

**To a new project.** Dev stays as it is, but the copy costs money each month until you delete it. The dashboard shows the price before you start ([Restore to a new project](https://supabase.com/docs/guides/platform/clone-project)). The copy's scheduled jobs start by themselves, and its Vault still has dev's address and secret, so they call dev's functions.

1. In dev's **Database**, **Backups**, open **Restore to a New Project**, pick a backup and start.
2. Right after that, run the `cron-secret` job on dev. If the job says to run it again, do it at once. The copy keeps the old secret, so dev's functions refuse it ([Supabase's advice](https://supabase.com/kb/troubleshooting/how-to-stop-pg_cron-jobs-from-running-on-a-restored-project-or-branch)).
3. When the copy is ready, stop its jobs in its own SQL editor: `select cron.alter_job(jobid, active := false) from cron.job;`.
4. In the copy, check that `select max(version) from supabase_migrations.schema_migrations;` and `select count(*) from identity.accounts;` give what you expect for that day.
5. Delete the copy: it holds members' data, and it costs money. Read its name twice before you confirm.

### Rehearsals

| Date | What was restored | How long it took | Problems |
| --- | --- | --- | --- |
| | | | |

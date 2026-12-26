# Purge failure

Checks `purge_overdue` and `job_delete_account`. Owner: Logan. Level: ticket. `purge_overdue` warns when an account is 26 hours past its `purge_at` and still not purged, and fails at 48 hours. `job_delete_account` fails when the daily run is missing or failed.

## What it means

Each day at 09:00 UTC `kv-delete-account` calls `identity.purge_tick()`, which calls the `delete-account` function. For each account in `api.due_purges()` it removes Storage files and then calls `api.purge_account` (see `docs/agents/functions.md`, "Account purge"). An account due just after a run waits up to a day, so an account past `purge_at` is normal for up to 24 hours. Past that, a member's data is kept longer than the 14 days the app promises.

## First checks

1. Overdue accounts: `select account_id, access_state, purge_at from identity.accounts where access_state in ('deletion_pending', 'age_ineligible') and purge_at < now() - interval '1 day' order by purge_at;`
2. The runs: `select id, started_at, status, stats, error from kernel.job_runs where job = 'delete-account' order by id desc limit 5;` `stats.failed` counts accounts that failed; `stats.left` counts accounts left for the next run.
3. The function's logs (`delete-account`): `account_failed` lines give the account id, the step (`apple`, `storage`, `purge`) and the code.
4. The last admin is never purged (`identity.is_last_admin`): that account is not listed as due and this check does not count it.

## Fix

- A step failed for one account: fix the cause (for example a Storage error), then wait for the next run or run it now: `select identity.purge_tick();` Every step is safe to repeat.
- Step `apple` failed (`apple_revoke_retry` lines give the code; never the token): the stored Sign in with Apple token could not be revoked. `provider_config` means the function secrets: check `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` and `APPLE_CLIENT_ID` are all set and match the Apple key (`supabase secrets list`; see `docs/agents/session-facts.md`, "Turning on Apple token revocation"; reason `not_configured` means one is unset). `provider_unavailable`, `timeout` or `network` is Apple or the network; `provider_refused` is Apple refusing the token (its `apple_error`). The account is retried each run until `identity.apple_revoke_retry_days` (placeholder 3) after its `purge_at`; then it is purged without the revocation, counted as `stats.apple_failed` and logged as `apple_revoke_failed` at error level. To give a fix more time, raise that key before the cap passes: `update kernel.config set value = '7' where key = 'identity.apple_revoke_retry_days';`. The cap stops a wrong key or a long outage from holding a member's deletion for ever.
- The run did not happen: see [cron job failure](job-failure.md) for `kv-delete-account`, and check the function is deployed.
- `stats.left` above 0 every day: more accounts are due than one run finishes; raise `identity.purge_batch` or run the tick again.
- Never delete an auth user by hand to clear the list, in SQL or with Delete user in the dashboard: see below for what stays behind. How to remove a member instead: [Remove a member](../operations.md#remove-a-member).

## After a dashboard delete

Delete user in the Supabase dashboard removes the sign-in record and the rows under it, and runs none of the purge steps. It can't be undone. To finish what it skipped, in the SQL editor:

1. The account's id, if you didn't note it. Files and evidence still carry it:

   ```sql
   select distinct x.account from (
     select split_part(o.name, '/', 1) as account from storage.objects o
     where o.bucket_id in ('media', 'claims', 'posts', 'feedback')
     union all
     select e.subject_account_id::text from moderation.evidence e) x
   where x.account is not null
     and not exists (select from identity.accounts a where a.account_id::text = x.account);
   ```

2. The purge, for each id: `select api.purge_account('<account id>');`. It accepts an account that is gone. It starts the 365 days of the evidence about it, and takes the id out of the moderation log and the events.
3. The files: in Storage, delete the folder named with the id in the buckets `media`, `claims`, `posts` and `feedback`, where there is one. SQL can't delete files.
4. The groups with no owner, with the organizer who joined first, if there is one:

   ```sql
   select g.group_id, g.name,
     (select m.actor_id from groups.memberships m
      join actors.actors a on a.actor_id = m.actor_id
      where m.group_id = g.group_id and m.role = 'organizer' and a.status = 'active'
      order by m.joined_at, m.actor_id limit 1) as next_owner
   from groups.groups g
   where g.state = 'active' and not exists (
     select from groups.memberships m where m.group_id = g.group_id and m.role = 'owner');
   ```

   Music and Louisiana History are in this list until the first admin is made, and need nothing. For each of the others, make `next_owner` the owner: `update groups.memberships set role = 'owner' where group_id = '<group id>' and actor_id = '<next owner>';`. With no `next_owner`, archive the group: `update groups.groups set state = 'archived', updated_at = now() where group_id = '<group id>';`.

5. The pages nobody manages now, so that they can be claimed again:

   ```sql
   update actors.pages p set claimed = false, updated_at = now()
   where p.claimed and not exists (
     select from actors.page_roles r where r.page_actor_id = p.actor_id);
   ```

6. The direct conversations with the deleted member, with the other person's messages in them, as a purge does:

   ```sql
   delete from messaging.conversations c
   where c.kind = 'direct' and (
     select count(*) from messaging.participants p
     where p.conversation_id = c.conversation_id) < 2;
   ```

7. If it was the only admin: `select count(*) from identity.roles where role = 'admin';` answers 0. Sign up again with an invite code, then make that account the admin ([First run on a hosted project](../agents/session-facts.md#first-run-on-a-hosted-project-k99-owner-steps), step 4).

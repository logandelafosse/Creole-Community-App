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
- Never delete an auth user by hand to clear the list: its Storage files would stay.

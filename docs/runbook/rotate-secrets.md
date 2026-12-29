# Rotating secrets

Owner: Logan. Rotate a secret when it may have leaked (shared in a message, committed, seen in a log), when someone who had it leaves, and at least once a year. Names are in `docs/agents/session-facts.md`; values never go in the repo, logs or chat.

## Cron secret (`KV_CRON_SECRET` and the Vault secret `kv_cron_secret`)

The two must match: every cron tick sends the Vault value, and the functions accept only the function secret.

Run the `cron-secret` job, which does steps 1 to 3 and shows the value to nobody ([Run the steps from GitHub](../deployment.md#run-the-steps-from-github)), and then do step 4. By hand:

1. Make a new long random value on your own computer (for example `openssl rand -hex 32`).
2. Set the function secret: `supabase secrets set KV_CRON_SECRET=<new value> --project-ref <ref>`.
3. At once, update Vault in the SQL editor: `select vault.update_secret((select id from vault.secrets where name = 'kv_cron_secret'), '<new value>');`
4. Ticks between steps 2 and 3 get a 401 and do nothing; the outbox catches up on the next minute. Check that `kernel.job_runs` gets new `dispatch-events` rows and `select * from api.health_checks();` shows `outbox_lag` passing.

## Screening provider key (`KV_SCREENING_API_KEY`)

1. Make a new key in the provider's console.
2. `supabase secrets set KV_SCREENING_API_KEY=<new key> --project-ref <ref>`, then revoke the old key at the provider.
3. A wrong key shows as `screening_provider_config` in the `screen-content` logs; events retry, so nothing is lost.

## Expo access token (`EXPO_ACCESS_TOKEN`, only if enhanced push security is on)

1. Make a new token in the Expo account, set it with `supabase secrets set`, then revoke the old one.

## Supabase service role and API keys

Edge Functions get `SUPABASE_SERVICE_ROLE_KEY` from Supabase itself. Rotating it is done in the Supabase dashboard (project settings, API keys) and changes it for every function at once; the app's publishable key may change too, which needs a new EAS environment value and an app build. Plan this one; do it right after a suspected leak.

## Alert channels (`KV_NTFY_TOPIC`, `KV_NTFY_TOKEN`, `KV_SENTRY_DSN`)

1. ntfy: subscribe to a new random topic in the phone app, set it as `KV_NTFY_TOPIC`, then unsubscribe from the old one. A token is revoked in the ntfy account.
2. Sentry: make a new client key in the project's settings (Client Keys), set its DSN as `KV_SENTRY_DSN` and as the GitHub repository secret `SENTRY_DSN`, then disable the old key. `SENTRY_SETUP_TOKEN` (GitHub, environment `dev`): make a new personal token in Sentry, set it, then delete the old one.
3. Send a test: [Alerts](alerts.md#fix).

## Photo backup key (`KV_BACKUP_B2_KEY_ID`, `KV_BACKUP_B2_KEY`)

1. At Backblaze, make a new key for the same bucket ([Photo backup](photo-backup.md#turn-it-on), step 4) and set both secrets.
2. Run `select media.backup_tick();`, check the answer, then delete the old key.

## Later secrets

The Sentry auth token (`SENTRY_AUTH_TOKEN`, an EAS secret for source maps) and the Apple sign-in revocation key get the same treatment: new value, set it, revoke the old one, check the health query.

# Hosted jobs, without the owner's computer

Everything that used to need a command on Logan's computer, and how an agent in the cloud does it. Logan asked for this on 2026-12-27. `live` is the project the scripts call `prod`.

## Rules

1. **Dev:** an agent runs a job on dev when its task needs it, from what is on `main`.
2. **Live:** an agent changes something on live only when Logan has said yes to that job, on live, in his own words, each time. On GitHub he also approves the run (**Review deployments**). That press is his. Agents use his GitHub account, so GitHub can't tell the difference: an agent never approves a run, changes an environment's rules or adds a secret, by any route.
3. **Migrations and functions go through GitHub, never through the Supabase connector.** `apply_migration` records a version of its own, and `migrate.mjs` then stops with "applied but its file is missing". `deploy_edge_function` sends files that an agent retyped, not the ones on `main`. No other change to the schema either: that is a migration. The only connector tools for these projects are the ones that read (`list_*`, `get_*`, `query_logs`), `execute_sql` and `create_edge_function_secret`; never the ones for branches, pausing or restoring.
4. **The connector's `execute_sql` can write to both projects, and nothing technical stops it.** Reading is fine on both: states, counts and error codes, never members' content, join codes or `vault.decrypted_secrets`. Writing is only for the one-line jobs below and the settings a runbook page names, one statement at a time.
5. **Join codes:** only Logan gives them out. Make them when he asks, and show them to him in the private conversation. A code never goes in a workflow, a log, an issue, a commit or a pull request.
6. **Secrets:** never ask for a value, read one or print one. Logan types them into GitHub, Supabase or Expo.
7. The repo and its Actions logs are public. When a job fails, the log has the error's code; read the rest in the project's Postgres logs (the connector's `query_logs`). When `verify` fails, the log has only a number; run `scripts/db/verify.sql` through the connector to see what. Copy neither into anything public before it is fixed.

## Which way for which job

| Job | How | On live |
| --- | --- | --- |
| Which migrations are waiting; checks on the database | GitHub, `check` | Approval |
| Apply the migrations, then verify | GitHub, `migrate` | Approval |
| Deploy every Edge Function | GitHub, `functions` | Approval |
| Load the library from `data/library/nouzot.json` | GitHub, `library` | Approval |
| Make the scheduled jobs' secret, or replace it | GitHub, `cron-secret` | Approval |
| See what differs in Sentry from `tools/sentry/definition.mjs` | GitHub, `sentry-check`, on `dev` only | |
| Make Sentry's dashboard and alerts match that file | GitHub, `sentry`, on `dev` only | |
| Set how often the robots try, or turn them off | Connector: `select ops.robots_every(15);` or `(0)` ([runbook](../runbook/robot-check.md)) | His yes |
| Have the robots try what an update touched, right after it | Connector: `select ops.robots_try(array['post', 'photo', 'comment', 'message', 'going', 'report', 'join_group']);` ([runbook](../runbook/robot-check.md#after-an-update)) | His yes |
| Join codes | Connector: `select identity.bootstrap_invite_codes(<count>, <uses each>);` or Logan, on the admin screen | His yes |
| First admin | Connector: the two calls below | His yes |
| Any other function secret | Connector: `create_edge_function_secret` opens the page where Logan types the value | Logan |
| An app build | Expo connector: `build_run` | His yes |
| Upload a build to TestFlight or Google Play | Expo connector: `build_submit` | His yes |
| Change a key in Expo's settings | Logan, on expo.dev: the project, **Environment variables** | Logan |
| The community's rules, after the first text (migrations `0151` and `0152`) | Logan, on the admin screen | Logan |
| A feedback item's reply address or screenshots | Logan, in Supabase's SQL editor (`select feedback.contact_for('<reference>');`) or Storage | Logan |

The scripts in `scripts/db` and `tools/app` still work on a computer.

## Start a GitHub job

The workflow is **Hosted project**. It runs from `main` only.

```sh
gh api -X POST repos/logandelafosse/Creole-Community-App/actions/workflows/hosted.yml/dispatches \
  -f ref=main -F return_run_details=true -f 'inputs[target]=dev' -f 'inputs[job]=check'
```

The answer has the run's ID. Follow that run, not the newest in the list, and start the next job when it is done. Never re-run an old run: it uses the old commit. Start a new one. For live, tell Logan what the run will do before he approves it: the pending migrations are the files in `supabase/migrations/` that `list_migrations` (connector) doesn't have.

- Order on a project: `migrate`, `functions`, and then, the first time only, `cron-secret`.
- `cron-secret` always makes a new value. Dev has one since 2026-12-27, so run it there only to replace it. It writes the function secret and Vault together and shows the value to nobody. If it says to run it again, do it at once: until then every scheduled job gets a 401.
- `functions` deploys the commit on `main`. Compare with `list_edge_functions` afterward.
- `guard` stops every job when the GitHub environment isn't protected as [Deployment](../deployment.md#run-the-steps-from-github) says.

## First admin

Once per project, after Logan has signed in to the app. In one `execute_sql` call, with the email he signed in with:

```sql
select groups.bootstrap_owner(moderation.bootstrap_admin('<email>'));
```

It is refused once another account is admin.

## Build on Expo

Once Logan has linked this repo to the project on Expo, `build_run` takes the app ID (`EAS_PROJECT_ID` in `apps/mobile/app.config.ts`), `gitRef: main`, `baseDirectory: apps/mobile`, a platform, and a `buildProfile`: `preview` for Nouzòt (Dev) on Android, `testflight` for Nouzòt (Dev) on iPhones, `production` for the store app. The free plan has a monthly number of builds, so build when someone will install it. Each platform's first build with a new app ID is made by a person, because it creates the signing keys.

Before it installs anything, every build checks that Expo's Supabase settings belong to its own project (`tools/hosted/check-build.mjs`), and stops if they don't.

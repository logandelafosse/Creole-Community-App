# Deployment

This document describes how the Nouzòt app gets from the repository to a hosted environment. The project owner does these steps, or a coding agent does them for the owner, because they need accounts that only the owner has. If you're contributing, read it to learn how your change reaches members.

Nothing deploys on its own. CI checks each pull request, and merging to `main` doesn't change a hosted project or publish an app.

## From a pull request to dev

The following diagram shows the path of a change to the hosted development project:

<!-- Drawn from: jobs .github/workflows/ci.yml; jobs .github/workflows/pr-gates.yml; jobs .github/workflows/owner-review.yml; jobs .github/workflows/fix-proof.yml; jobs .github/workflows/hosted.yml. Compared: 0a20fb93 -->

```mermaid
flowchart TD
  branch["A branch with the change<br/>and its tests"] --> review["Somebody else<br/>reviews exactly that code"]
  review --> pr["Pull request"]
  pr --> checks["The checks are green: CI,<br/>pr-gates, and reviewed"]
  pr --> owner["owner-review is green, after<br/>the owner's Approve,<br/>if it needs one"]
  checks --> main["Merged into main.<br/>Nothing is deployed yet"]
  owner --> main
  main --> job["Someone starts the Hosted<br/>project workflow, for dev"]
  job --> guard["guard: is the environment<br/>still protected?"]
  guard --> migrate["migrate:<br/>the database"]
  guard --> functions["functions:<br/>the server code"]
```

- A fix has one more check, `fix-proof`. New code needs a new review, and the checks run again. Most changes don't wait for the owner. For the kinds that do, see [Changes that wait for the owner](agents/owner-review.md).
- Each job is a run of its own, and has its own `guard`. When a change needs both jobs, `migrate` comes first. For all the jobs, see [Run the steps from GitHub](#run-the-steps-from-github).
- The app on a phone changes only with a new build. See [Build the mobile apps](#build-the-mobile-apps).
- On the live project, the same jobs also wait for the owner's approval, each time.

## Environments

| Environment | Backend | App |
| --- | --- | --- |
| Local | The Supabase stack on your computer | A browser, a simulator, or Expo Go |
| Development | The hosted development project | Nouzòt (Dev), `app.nouzot.community.dev` |
| Production | The hosted production project | Nouzòt, `app.nouzot.community` |

The two apps have different names, icons, bundle IDs, and link schemes, so one phone can have both. The `APP_VARIANT` setting picks which one a build makes. `apps/mobile/app.config.ts` defines them.

Nouzòt (Dev) says so in the app: "Dev version" shows at the top of every screen, and after you sign in, a message tells you that what you do there isn't permanent. Local runs, including Expo Go, are the dev version unless you set `APP_VARIANT`. This follows `APP_VARIANT`, and the app config refuses to pair the dev version with the production project, or the other way around.

## Switch between dev and live

Run these commands in the repository's top folder. "Dev" is the hosted development project, and "live" is the hosted production project.

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the app on dev, in Expo Go |
| `npm run live` | Runs the app on live, in Expo Go |
| `npm run build:dev` | Builds Nouzòt (Dev) on Expo, for Android |
| `npm run build:testflight` | Builds Nouzòt (Dev) on Expo, for iPhones, to share through TestFlight |
| `npm run build:live` | Builds the store app on Expo, for Android |

- For another platform, add it at the end: `npm run build:dev -- ios`, or `-- all`. On an iPhone, a `build:dev` build installs only on phones that are registered with the Apple team. To share with other people, use `build:testflight`.
- To pass options to Expo, add them the same way: `npm run dev -- --tunnel`.
- The live commands ask you to type `live` first.
- A command stops if the project refuses the saved key, or doesn't have the migrations yet.
- The build commands check the settings on Expo first, and build nothing if they belong to the other project.
- In Expo Go, "Dev version" at the top of the screen means dev. Live has no mark. Sign in to live with an email code, because Google and Apple sign-in can't return to Expo Go there.

### Set up the keys once

1. If a build is running on Expo, wait until it finishes.
2. In the top folder, run:

   ```sh
   npm run setup:keys
   ```

3. When it asks for a key, open the page that it shows, copy the publishable key, and paste it.

The command tests each key and saves both in `apps/mobile/.env.keys`, which Git ignores. Then it sets the two Supabase values in Expo's environments: `production` gets live, and `preview` and `development` get dev. It replaces only those two values, and checks the result. If it stops partway, or to check the settings again later, run it again. To change a key, delete `apps/mobile/.env.keys` first.

The publishable keys are safe to ship in an app, but the project owner keeps them out of this public repository. The project addresses are in `apps/mobile/backends.json`. For a copy of the app with its own projects, change them there.

Don't use `eas integrations:supabase:connect` for this project. It writes one address for all of Expo's environments, so production would use dev. If someone runs it, run `npm run setup:keys` afterward.

## Order of a release

Deploy to development first, test there, and then repeat on production. In each environment, use this order:

1. On production, confirm that there's a recent database backup. In the Supabase dashboard, open **Database**, **Backups**, and read the time of the newest one. If it's more than a day old, stop. See [Database backup](runbook/database-backup.md#before-a-risky-change).
2. [Apply the database migrations.](#apply-migrations)
3. [Deploy the Edge Functions.](#deploy-edge-functions)
4. [Build the app](#build-the-mobile-apps), and [the web app](#build-the-web-app) if it's hosted.

The migrations go before the functions and the app, because both call the database. Members don't all update at once, so a migration must keep working with the app versions that are already installed.

You can do steps 2 and 3 [from GitHub](#run-the-steps-from-github), or on your own computer as the sections after it describe.

## Run the steps from GitHub

The **Hosted project** workflow runs these jobs, so that no computer needs the project's passwords. To start one, open **Actions**, **Hosted project**, and **Run workflow**, or see [Hosted jobs](agents/hosted-jobs.md) for the API call.

| Job | What it does |
| --- | --- |
| `check` | Lists the migrations that aren't applied. If there are none, runs `verify` |
| `migrate` | Applies the migrations, and then runs `verify` |
| `functions` | Deploys every Edge Function |
| `library` | Loads the library from `data/library/nouzot.json` |
| `cron-secret` | Makes a new secret for scheduled jobs, and stores it in the function secret and in Vault |
| `sentry-check` | Lists what differs in Sentry from `tools/sentry/definition.mjs`. Runs on `dev` only |
| `sentry` | Makes Sentry's dashboard and alerts match that file. Runs on `dev` only |

The secrets are in two GitHub environments, `dev` and `live`. The repository is public, so each environment needs these rules, and **Hosted project** stops if one is missing:

- **Deployment branches and tags:** selected branches, with `main` as the only one. A pull request or another branch can't use the secrets.
- **Allow administrators to bypass configured protection rules:** off.
- **Required reviewers**, on `live` only: the project owner, who then approves each run. Leave **Prevent self-review** off if the same account starts the runs.

Each environment has these secrets, with the values of its own Supabase project:

| Secret | Value |
| --- | --- |
| `SUPABASE_DB_URL` | The **Session pooler** address, with the database password. GitHub can't reach the direct address, which needs IPv6 |
| `SUPABASE_PUBLISHABLE_KEY` | The publishable key, for the check that only the `api` schema is exposed |
| `SUPABASE_ACCESS_TOKEN` | A Supabase access token for this project only, with **Read and write** on **Edge Functions** and **Edge function secrets**, and nothing else |
| `SENTRY_SETUP_TOKEN` | On `dev` only. A Sentry personal token with **Project** and **Organization** on Read, **Alerts** on Read & Write, and nothing else |
| `SENTRY_DSN` | On `dev` only, and not for these jobs. The app's Sentry address, for the daily look at [tests that fail at random](testing.md#tests-that-fail-at-random). It can only send |

The logs are public. They show file names, error codes, and how many problems `verify` found, and never a secret, a member's data, or which table has a problem. For the full text of a database error, see the project's Postgres logs.

These rules keep the secrets away from everyone who can't change `main`. They don't stop someone who uses the owner's own GitHub account, as this project's coding agents do: for them, waiting for the owner's approval is a rule in [Hosted jobs](agents/hosted-jobs.md), and a hook that refuses the plain commands. To make GitHub enforce it, give agents an account of their own, without the administrator role.

## Before you begin

- Install the packages with `npm ci`.
- For Edge Functions, install the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) and sign in.
- For app builds, install the [EAS CLI](https://docs.expo.dev/eas/) and sign in.
- For each hosted project, make a file in the repository's root folder: `.env.dev` for development, or `.env.prod` for production. Git ignores both files.

  ```none
  SUPABASE_DEV_REF=<project ref>
  SUPABASE_DEV_DB_URL=<database URL>
  SUPABASE_DEV_URL=<project URL>
  SUPABASE_DEV_PUBLISHABLE_KEY=<publishable key>
  ```

  In `.env.prod`, the names start with `SUPABASE_PROD_`. The last two are for the check that only the `api` schema is exposed. Without them, `verify` skips that check and can still pass.

Never commit these files or paste their values into an issue or a pull request.

## Apply migrations

`scripts/db/migrate.mjs` applies the files in `supabase/migrations/` in order. It records each one in the project, and refuses to run if the database URL belongs to a different project. Every script that takes `--env` also compares the project ref with `apps/mobile/backends.json`: `--env dev` never runs on the live project, and `--env prod` never runs on the development one.

1. See what would be applied:

   ```sh
   node scripts/db/migrate.mjs plan --env dev
   ```

2. Apply it:

   ```sh
   node scripts/db/migrate.mjs apply --env dev
   ```

3. Check the result:

   ```sh
   node scripts/db/migrate.mjs verify --env dev
   ```

   It prints one line for each problem it finds, such as a table without row-level security, or data that belongs only to the local stack.

For production, use `--env prod`. The script asks you to type the project ref before it changes anything.

Each migration runs in its own transaction. If one fails, that migration is rolled back, and the ones before it stay.

There are no down migrations. To undo a change, write a new migration. The script stops if a file that was already applied has changed or is missing, so never edit a merged migration.

A new project also needs invite codes, a first admin, and community rules. See [First run on a hosted project](agents/session-facts.md#first-run-on-a-hosted-project-k99-owner-steps).

## Deploy Edge Functions

Each folder in `supabase/functions/` is one function, except `_shared`.

1. Deploy every function, or add a name after `deploy` for one:

   ```sh
   supabase functions deploy --use-api --project-ref <project ref>
   ```

   `supabase/config.toml` has the settings for each function. They turn off the check at the gateway, because scheduled jobs don't have a user token. Each function checks its caller itself.

2. If the function needs a secret, set it. For the names, see [Server-only secrets](agents/session-facts.md#server-only-secrets-supabase-function-secrets).
3. The first time you deploy to a project, store the two Vault secrets that scheduled jobs use. See [Turning on the outbox dispatcher](agents/session-facts.md#turning-on-the-outbox-dispatcher-per-hosted-project-not-done-yet).

If you change a file in `supabase/functions/_shared/`, deploy every function that imports it. If you change `packages/catalogs/` or `packages/localization/src/render.ts`, deploy `send-push` again, because it uses the app's text.

## Build the mobile apps

EAS, Expo's build service, builds the apps. `apps/mobile/eas.json` defines four build profiles:

| Profile | App | Use |
| --- | --- | --- |
| `development` | Nouzòt (Dev) | A development client for people who work on the code |
| `preview` | Nouzòt (Dev) | An installable test build |
| `testflight` | Nouzòt (Dev) | A test build for iPhones, shared through TestFlight |
| `production` | Nouzòt | A store build |

To start a `preview` build for Android, run the following command. For a store build, use `build:live`. See [Switch between dev and live](#switch-between-dev-and-live).

```sh
npm run build:dev
```

The Supabase address and publishable key come from an EAS environment, which `npm run setup:keys` sets. The `testflight` profile uses the `preview` environment, and each of the others uses the one with its own name. You can also run `eas build` yourself in `apps/mobile`, or start the build from Expo's site. Before it installs anything, each build in this Expo project checks both values, and stops if one is missing or belongs to the other project.

To build for TestFlight and upload the result to App Store Connect, run the following command. Before the first build, do the Apple steps in [Share the dev app on iPhones](beta/README.md#g-share-the-dev-app-on-iphones).

```sh
npm run build:testflight -- --auto-submit
```

The first Android build asks to generate a keystore. Say yes: Expo keeps it, and later builds install as updates only when they use the same one.

Android test builds of Nouzòt (Dev) exist. There's no iPhone build and no store build yet. For the full path from an Expo account to testers, including the App Store and Google Play, see [Beta: from zero to testers posting](beta/README.md).

## Build the web app

The web app is a folder of static files that any static host can serve.

1. Set `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `APP_VARIANT` in your shell. If the site is served below a path, such as a GitHub Pages project site, also set `WEB_BASE_URL` to that path.
2. In the same shell, build the files and prepare them for the host:

   ```sh
   npm run build
   node tools/release/prepare-web.js --host <host>
   ```

   For `<host>`, use `github-pages`, `cloudflare-pages`, or `netlify`.

3. Upload `apps/mobile/dist/web`.
4. Let the Edge Functions answer the site, so that link previews and feedback work in a browser. Set the function setting `KV_WEB_ORIGINS` to the site's origin, without a path:

   ```sh
   supabase secrets set KV_WEB_ORIGINS=https://<web host> --project-ref <project ref>
   ```

`npm run build` also exports the iOS and Android bundles, checks their size, and looks for server keys in them. The second command stops if the Supabase settings are missing, if a setting changed after the build, or if the build uses the stand-in account. It also stops if the build isn't the version that `APP_VARIANT` names, and warns you if it's the dev version. For the site that members use, set `APP_VARIANT` to `production` before you build.

No host is chosen yet. For the redirect addresses that sign-in needs and the other steps, see [Web app](agents/session-facts.md#web-app-k104-needs-logan-not-done-yet).

## Check a release

After each deployment, do the following:

1. In the Supabase SQL editor, run `select * from api.health_checks();`. For what the results mean, see [Operations](operations.md#check-the-systems-health).
2. Sign in to the app, and then write and delete a post.
3. For an app build, go through the journeys in [Device tests](testing.md#device-tests).

## Roll back

| Part | How to undo a bad change |
| --- | --- |
| A merge | `npm run undo -- <pull request number>` makes a branch that takes it back, except its migrations. It then merges like any pull request. For agents, see `.agents/playbooks/undo-a-merge.md` |
| Migration | Write and apply a new migration that reverses it |
| Data | Restore a backup, which loses everything written since. See [Database backup](runbook/database-backup.md#restore) |
| Edge Function | Undo the merge, and then run the `functions` job, which deploys only what's on `main`. From your own computer, you can instead check out the earlier commit and [deploy the function](#deploy-edge-functions) |
| Web app | Upload the earlier build |
| Mobile app | Build and submit a new version. The project doesn't use over-the-air updates |
| Setting in `kernel.config` | Set the earlier value in the SQL editor |

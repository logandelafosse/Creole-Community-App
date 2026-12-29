# Session facts

Names, not values. Secret values never go in the repo.

## Environments

| Environment | Supabase | App variant |
| --- | --- | --- |
| local | Container Postgres for pgTAP | Dev client |
| dev | `LACreoleCommunityApp-Dev` (organization `LACreoleCommunityApp`, us-east-1, Supabase Pro) | Dev variant |
| prod | `LACreoleCommunityApp` (organization `LACreoleCommunityApp`, us-east-1, Supabase Pro) | Prod variant |

The Supabase project `LAFrenchLearner` runs the nouzot.app website; it is not the app's, and the app reads Nouzòt's content only as an outside source (`sources`). Logan moved the organization to Supabase Pro on 2026-12-19. Google and Apple sign-in in Expo Go use the dev project, whose redirect URLs list `exp://**` (`docs/setup/auth.md`); prod never lists it.

## Applying migrations to hosted projects

`node scripts/db/migrate.mjs status|plan|apply|verify --env dev|prod`. No psql install is needed: the scripts in `scripts/db` that touch a hosted project talk to Postgres through the `pg` npm package, which `npm ci` installs (Logan, 2026-12-20). It reads `SUPABASE_<ENV>_REF` and `SUPABASE_<ENV>_DB_URL`, from the shell or from a gitignored `.env.dev` or `.env.prod` in the repo root (one `NAME=value` per line; a value set in the shell wins), refuses a URL whose project ref differs, the live project's ref under `--env dev` or the dev project's under `--env prod` (compared with `apps/mobile/backends.json`; `bootstrap.mjs`, `import-library.mjs` and `scripts/feedback` do the same), or a URL whose password still has the template's brackets or needs encoding, never prints the password, says what to try when the connection fails, and stops a prod apply unless the prod ref is typed back (or given with `--confirm`). History is kept in `supabase_migrations.schema_migrations`; a changed or missing applied file stops the run. `verify` runs `scripts/db/verify.sql` and, with `SUPABASE_<ENV>_URL` and `SUPABASE_<ENV>_PUBLISHABLE_KEY`, checks that only `api` is exposed. It also fails when `realtime.messages` exists without the private-channel join policy `kv_messaging_join` or without `realtime.send` (K66); `select messaging.ensure_realtime_policy()` re-applies the policy. On dev and prod it also fails (`local_invite_code`) when the local stack's invite code from `supabase/seed.sql` is there; `delete from identity.invite_codes where code_hash = identity.invite_hash('LOCAL-INVITE');` removes it. `--env local` skips that check.

| Project | Ref variable | Status |
| --- | --- | --- |
| dev | `SUPABASE_DEV_REF` | `llubcuglktmufqjbllvv`, created 2026-12-19 |
| prod | `SUPABASE_PROD_REF` | `wvrcauxtrqdyqtwryadz`, created 2026-12-19 |

In the cloud, an agent runs these through GitHub, not from a shell: [Hosted jobs](hosted-jobs.md) says which job goes which way, and what needs Logan's yes first.

## First run on a hosted project (K99, owner steps)

Hosted projects never run `supabase/seed.sql`. The day-one data (pages Jou Jòrdi, Nouzòt and Chinbo, groups Music and Louisiana History, the suggestion list, a starter word filter, every config key) comes with the migrations, last `0061_seed_beta.sql`, whose header lists every placeholder value under "Placeholders for Logan". Do dev first, then prod with `--env prod` (the prod ref is typed back, as for `migrate.mjs`).

1. `node scripts/db/migrate.mjs apply --env dev`, then `verify --env dev`.
2. Invite codes: `node scripts/db/bootstrap.mjs invites --env dev --count 25` (add `--max-uses <n>` for a code several people share). The codes are printed once and only their hashes are stored, so keep them somewhere safe right away. Codes from this script never expire. Once you are an admin, the admin screen lists them, shows who used each one, and can cancel them; codes made on that screen expire after 14 days unless you change it (`identity.invite_default_days`).
3. Sign up in the dev app with one of the codes, through the rules step.
4. `node scripts/db/bootstrap.mjs admin --env dev --email <the email you signed in with>`: your account becomes the admin and the owner of Music and Louisiana History. It is refused once another account is admin; name later admins on the admin screen.
5. On the admin screen, check the community's rules (version 3, from migrations `0151` and `0152`) and the word filter, before anyone else joins.
6. The library: `node scripts/db/import-library.mjs --env dev` loads nouzot.app's resources from `data/library/nouzot.json` (needs only the migrations, not the functions; nothing is posted to the feed). Check the Library tab, then run it with `--env prod` when dev looks right. Once Nouzòt publishes an export address, the same import can run from it instead: set `export_url` in `sources.sources.config` and run `select sources.start_import('nouzot');` (needs the functions and Vault secrets, step 5 of the outbox dispatcher below). Turn `announce` on only after checking the library. An export that lists Chinbo makes a second Chinbo page, beside the one 0061 seeds under source `seed`: keep one.

Both bootstrap commands and the library import use `SUPABASE_<ENV>_REF` and `SUPABASE_<ENV>_DB_URL` (also read from `.env.<env>`), refuse a URL for another project, and print no secret but the new codes. Without a computer: [Hosted jobs](hosted-jobs.md).

## App variants and builds

`apps/mobile/app.config.ts` reads `APP_VARIANT`; local runs default to `development`. Build profiles live in `apps/mobile/eas.json`.

| EAS profile | Variant | EAS environment | Distribution | App name | Bundle ID / package |
| --- | --- | --- | --- | --- | --- |
| `development` | development | development | internal, dev client | Nouzòt (Dev) | `app.nouzot.community.dev` |
| `preview` | development | preview | internal | Nouzòt (Dev) | `app.nouzot.community.dev` |
| `testflight` | development | preview | store, iOS only | Nouzòt (Dev) | `app.nouzot.community.dev` |
| `production` | production | production | store | Nouzòt | `app.nouzot.community` |

Expo Go also runs the development variant's JavaScript (`npx expo start --go`), with Expo Go's own bundle ID and `exp://` links; push, the calendar module, the Apple sheet and app links step aside there (`docs/setup/local.md`, "Run it in Expo Go"). Every native module must stay in Expo Go at its version (`tools/expo-go/check.js`).

The dev and prod apps have different bundle IDs, schemes (`nouzot-dev`, `nouzot`) and icons (the dev icon has a red band), so they install side by side. Logan chose the app name Nouzòt and the bundle ID `app.nouzot.community` (iOS bundle ID and Android package) on 2026-12-19; a bundle ID can't change after the first store upload.

EAS project: created by Logan on 2026-12-24. Its ID is `EAS_PROJECT_ID` in `apps/mobile/app.config.ts`; it is public. An `EAS_PROJECT_ID` value in the shell or an EAS environment overrides it.

## Client configuration (EAS environments)

- `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: set by `npm run setup:keys` (Logan's Mac), `production` to prod, `preview` and `development` to dev. The addresses are in `apps/mobile/backends.json`; `checkBackend` in `app.config.ts` stops a version that would use the other project. Logan keeps both keys out of the repo (2026-12-24): never write one in code, docs, tests or a PR. Day to day: `npm run dev`, `live`, `build:dev`, `build:testflight`, `build:live` ([Switch between dev and live](../deployment.md#switch-between-dev-and-live)).
- `EXPO_PUBLIC_SENTRY_DSN`: optional; turns on error reports ([Error reporting](#error-reporting)).
- `EXPO_PUBLIC_LINK_DOMAIN`: optional override of the share link domain. The domain is decided: `links.nouzot.app` (Decision K62), and unset, share links use it. Read in one place, `LINK_DOMAIN` in `packages/kernel/src/links.ts`. Still to do (Logan): point DNS for `links.nouzot.app` at the link site host. Not built yet: the link site (K63), iOS associated domains and Android app links. They must use the same domain. Share stays hidden until then: `SHARE_LINKS_ON` in the same file, off now ([Share links](../integrations.md#share-links)).

## Error reporting

`kernel.report(error, context)` sends only the route pattern, module and `Result` code, scrubbed of emails, tokens, keys and UUIDs (`packages/kernel/src/report.ts`). The provider is Sentry (`apps/mobile/src/sentry.ts`), chosen in `apps/mobile/src/reporting.ts`: phone builds only, when `EXPO_PUBLIC_SENTRY_DSN` is set. Sentry also catches unhandled errors, native crashes and hangs. For all but the last two, which the native SDKs send unfiltered, `safeEvent` lets out only the scrubbed error, its stack, our tags, phone facts and a random install ID, and breadcrumbs are off. Reporting is off in Jest and local development. The same switch turns on the count of what members come to do (`apps/mobile/src/stories.ts`); a new call that ends a story goes on its list. The bundler leaves Sentry out of a build without a DSN, so the `build` job's sizes don't include it (about 1.5 MB more on each phone platform, measured 2026-12-24).

To turn it on (Logan), in each EAS environment that builds an app to share (`preview`, `production`): `EXPO_PUBLIC_SENTRY_DSN` (plain text; it only allows sending) and `SENTRY_AUTH_TOKEN` (secret; an organization token from Sentry's settings, for source maps). In Sentry's project settings, turn off the storing of IP addresses. The organization and project names are in `apps/mobile/app.config.ts`. Then make a build, and check that a test error arrives with a readable stack: in the dev version, Settings ends with **Send a test error**. Before members use such a build, the privacy policy's Sentry lines need Logan's check.

## Turning on the outbox dispatcher (per hosted project, not done yet)

Steps 1 to 3 were done on dev on 2026-12-27. For prod, the `functions` job and then the `cron-secret` job do them ([Hosted jobs](hosted-jobs.md)).

1. Deploy every function: `npx supabase@2.122.1 functions deploy --use-api --project-ref <ref>`, the version CI uses (version 3 refuses `supabase/config.toml`). `supabase/config.toml` turns the gateway's JWT check off for each and names their import map, so the `--no-verify-jwt` in the steps below is no longer needed.
2. Set the function secret `KV_CRON_SECRET` to a new random value.
3. In the SQL editor, store two Vault secrets: `select vault.create_secret('<functions base URL>', 'kv_functions_url');` and `select vault.create_secret('<same KV_CRON_SECRET value>', 'kv_cron_secret');`.
4. Check: a new row appears in `kernel.job_runs` each minute, and `select * from api.outbox_status();` shows no growing lag.
   - To confirm by a person on the hosted project: `kernel.dispatch_tick()` (0003) posts with a 5 second request timeout, while a `dispatch-events` run may last about two minutes once screening is on. pg_net then drops the connection. Check that the hosted functions runtime finishes the run after the caller disconnects (a `kernel.job_runs` row ends `ok` with sensible stats, and events keep being delivered). If it doesn't, a new migration must raise that timeout; 0003 itself can't change.
5. The same Vault secrets turn on the source sync (`kv-sources-sync`, each minute; each feed of `sources.feeds` that is on is read hourly). Deploy it like the others: `supabase functions deploy sync-sources --no-verify-jwt --project-ref <ref>`. Jou Jòrdi's 16 feeds start switched off: `docs/runbook/news-feeds.md` says how to switch them on and check them. The Nouzòt import (K78) has no schedule: set its `export_url` in `sources.sources.config` (placeholder `https://example.com/nouzot/export.json`) once Nouzòt shares their export and its format is checked against `docs/agents/functions.md` [verify], then run `select sources.start_import('nouzot');`. It posts nothing while the source's `announce` is false (the default). After checking the backfill (`select * from sources.sync_state where source_key = 'nouzot';` shows `last_ok_at` and no `last_error`, and the library and directory look right), turn announcing on: `update sources.sources set config = config || '{"announce": true}' where source_key = 'nouzot';`. Later runs then post only resources new to the library.
6. The same Vault secrets turn on the screening sweep (`kv-screening-sweep`, every 15 minutes). Check with `select * from cron.job where jobname = 'kv-screening-sweep';`. It does nothing until screening is on (below).
7. The same Vault secrets turn on the daily account purge (`kv-delete-account`, 09:00 UTC, K98). Deploy it like the others: `supabase functions deploy delete-account --no-verify-jwt --project-ref <ref>`. Check `select * from kernel.job_runs where job = 'delete-account' order by id desc limit 5;`: `stats.failed` stays 0 and `stats.left` stays 0. A failed account is logged as `account_failed` (account id, step, code) and tried again the next day. `stats.apple_revoked` counts revoked Sign in with Apple tokens, `stats.apple_failed` tokens that could not be revoked within `identity.apple_revoke_retry_days` (placeholder 3) of `purge_at`, so the purge went on without it (logged as `apple_revoke_failed`; before that the account fails as `apple_revoke_retry` and is retried), and `stats.apple_skipped` Apple sign-ins with no stored token (below).

## Turning on screening (needs Logan; not done yet)

1. Confirm the provider (the code assumes an OpenAI-moderation-style endpoint) and update the privacy notice: post and comment text is sent to it. No provider covers Kouri-Vini.
2. Set the function secret `KV_SCREENING_API_KEY`. Until then screening is off, and the sweep screens the backlog once it is set.

## Turning on push (needs Logan; not done yet)

1. The EAS project: done, its ID is in `app.config.ts` (the app asks Expo for a push token with it).
2. Android: a Firebase project for each app variant (`app.nouzot.community.dev`, `app.nouzot.community`), and its FCM v1 service account key uploaded with `eas credentials` (Android, Push Notifications). Each app also needs its Firebase `google-services.json`, named by `android.googleServicesFile` in `app.config.ts`, which isn't set yet: without it the app gets no push token on Android. ([Expo: FCM v1 credentials](https://docs.expo.dev/push-notifications/fcm-credentials/))
3. iOS: an APNs key from the Apple Developer account, added with `eas credentials` (iOS, Push Notifications) for both bundle identifiers.
4. Deploy `send-push` with gateway JWT checks off, like the other functions: `supabase functions deploy send-push --no-verify-jwt --project-ref <ref>`, then redeploy `dispatch-events` (it has the new routes). [verify] that the deploy bundles the files `send-push` imports from `packages/catalogs` and `packages/localization/src/render.ts`.
5. Optional: if the Expo project requires an access token for sending, set the function secret `EXPO_ACCESS_TOKEN`.
6. Check on dev builds of both platforms that each type arrives (K102), in the member's language, and that a tap opens the right screen.
7. Decide the message preview rule. The placeholder: a message push names the sender ("Ana sent you a message.") and never shows the message.
8. Decide `notifications.push_max_age_minutes` (placeholder 60): a push not sent within this time is dropped.
9. The cron tick (`notifications.push_tick`, each minute) uses the same Vault secrets as the dispatcher (`kv_functions_url`, `kv_cron_secret`); it does nothing until they exist.

## Web app (K104, needs Logan; not done yet)

The web app is the web export of `apps/mobile`, for signed-in members only (ADR 0012, proposed until Logan answers K103). Hosting must be free; the options and their limits are in `docs/spikes/k103-web-hosting.md`.

1. Answer K103: (1) web for signed-in members only, members may read posts there; (2) which free host, and whether the link site's fallback page offers a link to the web app. Then set ADR 0012's status to accepted.
2. Make the site on the chosen host, one for dev and one for prod (two Cloudflare Pages projects or two Netlify sites; with GitHub Pages, one repo has one site, so prod would need a second repo or the dev site waits). Optional: a custom domain for each, apart from the link domain.
3. Build settings for each site: `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` of the matching Supabase project, `EXPO_PUBLIC_LINK_DOMAIN`, `APP_VARIANT` (`development` or `production`), and `WEB_BASE_URL` only when the site is served below a path (a GitHub Pages project site without a custom domain: `/Creole-Community-App`). Public values only; no secret goes in a web build.
4. Build command: `npm ci && npm run build && node tools/release/prepare-web.js --host <github-pages|cloudflare-pages|netlify>`; output folder `apps/mobile/dist/web`. The last step refuses a build without the Supabase settings. For GitHub Pages, set Pages' source to GitHub Actions or a `gh-pages` branch; a deploy workflow is a change to `.github/workflows/`, which is a person's change (AGENTS.md), so none is added yet. If one is added, it should run by hand (`workflow_dispatch`) only.
5. In each Supabase project (Authentication, URL Configuration), add to the redirect URLs the exact address Google and Apple sign-in return to on the web (`redirectUrl()` in `apps/mobile/src/session.ts`): `https://<web host>` when the site is served at the root, or `https://<web host><WEB_BASE_URL>/` with the trailing slash when it is served below a path (for a GitHub Pages project site, `https://logandelafosse.github.io/Creole-Community-App/`). Email code sign-in needs no redirect.
6. Google and Apple sign-in on the web go through Supabase's own callback, `https://<project-ref>.supabase.co/auth/v1/callback`, which native sign-in already uses. Google (OAuth client, Google Cloud console): add the web app's origin, `https://<web host>` with no path, to the authorized JavaScript origins; the authorized redirect URI stays the Supabase callback ([Supabase: Sign in with Google](https://supabase.com/docs/guides/auth/social-login/auth-google?platform=web)). Apple (Services ID, Apple Developer): its website domain is the Supabase project's domain and its return URL the Supabase callback, and the Services ID goes first in the Apple provider's Client IDs in Supabase ([Supabase: Login with Apple](https://supabase.com/docs/guides/auth/social-login/auth-apple)). Logan does both in the consoles; agents can't check them.
7. In each Supabase project, let the functions answer the web app: `supabase secrets set KV_WEB_ORIGINS=https://<web host> --project-ref <ref>`, the origin only, never `WEB_BASE_URL`'s path. Link previews and feedback need it on the web.
8. If Logan says yes to the fallback link (Q2), give the web app's address to the link site (K63), which then offers "Open on the web" (`docs/testing.md`, "Share links on a desktop").
9. Check on each site: a private window shows only the language and sign-in screens; email code sign-in reaches Home; a deep path such as `/post/<id>` loads after a reload (the host's fallback works); Add to calendar downloads an `.ics` file; once `SHARE_LINKS_ON` is on, Share copies the link where the browser has no share sheet.

## Turning on Apple token revocation (needs Logan; before beta builds, K105)

App Store guideline 5.1.1(v): deleting an account revokes its Sign in with Apple token. The code is in place; it does nothing until these steps are done.

1. Apple Developer account, Certificates, Identifiers & Profiles > Keys: create a key with Sign in with Apple enabled, configured for the primary App ID `app.nouzot.community`. Download the `.p8` file (only once) and note its Key ID and the Team ID. The dev bundle `app.nouzot.community.dev` needs Sign in with Apple on too (and, if it is its own primary App ID, a key for it) [verify].
2. Set the function secrets on dev: `supabase secrets set APPLE_TEAM_ID=... APPLE_KEY_ID=... APPLE_CLIENT_ID=app.nouzot.community.dev --project-ref <dev>` and `APPLE_PRIVATE_KEY` from the file (`supabase secrets set APPLE_PRIVATE_KEY="$(cat AuthKey_XXXX.p8)"`). Same on prod with `APPLE_CLIENT_ID=app.nouzot.community`. Keep the `.p8` file out of the repo; rotate it as `docs/runbook/rotate-secrets.md` says.
3. Apply `0064_apple_tokens.sql` and `0065_apple_token_limit.sql`, then deploy: `supabase functions deploy apple-token --no-verify-jwt --project-ref <ref>` and `supabase functions deploy delete-account --no-verify-jwt --project-ref <ref>` (the updated one).
4. Check on a dev build on an iPhone: sign in with Apple, then `select count(*) from identity.apple_tokens;` grows by one and the function logs show no `apple_exchange_failed`. Delete that test account, wait for its purge (or set its `purge_at` in the past and call the function), and check the run's `stats.apple_revoked` is 1 and the app is gone from the iPhone's Settings > Apple ID > Sign in with Apple list.
5. Accounts that signed in with Apple on web or Android have no stored token and are counted as `apple_skipped` when deleted. iOS members who signed in before step 3 get a token only at their next Sign in with Apple: the app sends Apple's code only at a sign-in, and a restored session sends none. Until then they too are counted as `apple_skipped` when deleted.
6. Decide `identity.apple_token_min_seconds` (placeholder 60): the least time between two `apple-token` exchanges for one account.

## Turning on feedback (needs Logan; not done yet)

The in-app help and feedback flow sends each item to the `send-feedback` function, which opens an issue in a separate private GitHub repo. Until these steps are done the function answers `not_configured` and admits nothing, and the app tells the member it didn't go through. Every step is Logan's (`AGENTS.md`, "Things that need a person"). The runbook for after it is on is [docs/runbook/feedback.md](../runbook/feedback.md).

1. Create the private repo under the account that owns the code repo, Issues on, nobody else added. Its name is a secret value: it goes only into `KV_FEEDBACK_REPO`, never into this repo.
2. Create its labels: `node scripts/feedback/labels.mjs --repo <owner/name>` with the GitHub CLI signed in (`--dry-run` first lists them and sends nothing). It refuses the public code repo and any repo this checkout's git remotes point at, and runs nothing if it can't read the remotes.
3. Create a GitHub App: no webhook, repository permission Issues read and write and nothing else, installable on your account only. Install it on the private repo only. Note the App ID and the installation ID (the number at the end of the install's settings address). Generate a private key and convert it: `openssl pkcs8 -topk8 -nocrypt -in <downloaded>.pem -out feedback-key.pem`.
4. Apply migrations `0079` to `0084` (they come with `node scripts/db/migrate.mjs apply --env dev`, then `verify --env dev`). This makes the `feedback` schema, its settings in `kernel.config`, the private `feedback` Storage bucket and its policies, the daily `kv-feedback-prune` job and the `feedback_unsent` and `job_feedback_prune` checks; `0084` adds the erasure queue (`feedback.erasures`, filled by the account purge), the twice-daily `kv-feedback-erase` job (09:10 and 21:10 UTC; it uses the same Vault secrets as the other scheduled functions) and the `feedback_unerased` and `job_feedback_erase` checks.
5. Set the function secrets on dev: `supabase secrets set KV_FEEDBACK_GITHUB_APP_ID=<id> KV_FEEDBACK_GITHUB_INSTALLATION_ID=<id> KV_FEEDBACK_REPO=<owner/name> KV_FEEDBACK_IP_SALT="$(openssl rand -hex 32)" --project-ref <dev ref>` and `supabase secrets set KV_FEEDBACK_GITHUB_PRIVATE_KEY="$(cat feedback-key.pem)" --project-ref <dev ref>`. Without the salt, members can send and visitors get `not_configured`.
6. Deploy with gateway JWT checks off, like every function here (visitors send without a session, and the function checks the caller itself; `supabase/config.toml` sets it): `supabase functions deploy send-feedback --no-verify-jwt --project-ref <dev ref>`. Then redeploy the other two the same way, `supabase functions deploy delete-account --no-verify-jwt --project-ref <dev ref>` and `supabase functions deploy media-cleanup --no-verify-jwt --project-ref <dev ref>`: their bucket lists now include `feedback`, so a purge removes an account's screenshots and unused screenshots are cleaned up. Then deploy the eraser, which blanks a deleted account's issues in the private repo: `supabase functions deploy feedback-erase --no-verify-jwt --project-ref <dev ref>`. It needs no new secret: it reads the same four `KV_FEEDBACK_GITHUB_*` and `KV_FEEDBACK_REPO` secrets, and the cron secret.
7. Check on dev: send one problem with a screenshot from a dev build or Expo Go. Its issue appears in the private repo, authored by the App, titled `Feedback <reference> · problem ...` with the labels. `select * from api.health_checks();` shows `feedback_unsent` passing. `node scripts/feedback/links.mjs --ref <reference> --env dev` prints a link that opens the screenshot (it needs `SUPABASE_DEV_URL` and `SUPABASE_DEV_SERVICE_ROLE_KEY` besides the database values, in `.env.dev`). Then send one from the sign-in screen while signed out, if visitors stay on. To check the eraser, delete a test account that sent one item, wait for its purge (or set its `purge_at` in the past and run `select identity.purge_tick();`; that call only starts the `delete-account` run, so wait until `select status from kernel.job_runs where job = 'delete-account' order by id desc limit 1;` shows `ok` rather than `running`, then run `select feedback.erase_tick();`), and check that the item's issue reads `Feedback <reference> · erased`, closed and locked, and that `select * from feedback.erasures;` shows it `erased`. Its earlier text is still in the issue's edit history: [Erasing feedback when an account is deleted](../runbook/feedback.md#erasing-feedback-when-an-account-is-deleted) says how to remove it.
8. Repeat steps 4 to 7 on prod (`--env prod`, `--project-ref <prod ref>` on every `supabase secrets set` and on the three deploys: `supabase functions deploy send-feedback --no-verify-jwt --project-ref <prod ref>`, then `delete-account`, `media-cleanup` and `feedback-erase` the same way; the same repo and App, a new salt). Delete `feedback-key.pem` from your computer once both projects have it.
9. Answer the open choices the flow ships with as placeholders (PRD "Help and feedback", section 7): member code, screenshots, signed-out feedback and the daily limit are `kernel.config` switches (`feedback.attach_member_code`, `feedback.screenshots_enabled`, `feedback.visitor_enabled`, `feedback.daily_limit`, `feedback.daily_limit_crash_extra`), changed in the SQL editor without a release.
10. Before public launch, the privacy policy (K107) names the flow: what is sent, that automated tools help sort it, and how long screenshots, reply addresses and items are kept.

## Server-only secrets (Supabase function secrets)

- Service role key (`SUPABASE_SERVICE_ROLE_KEY`; Supabase sets it, with `SUPABASE_URL` and `SUPABASE_ANON_KEY`, in every function)
- Screening provider key (`KV_SCREENING_API_KEY`; unset means screening is off)
- Expo access token (`EXPO_ACCESS_TOKEN`; optional, only if the Expo project turns on enhanced push security; read by `send-push`)
- Sign in with Apple token revocation (`apple-token`, `delete-account`): `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` (the `.p8` key as PEM), `APPLE_CLIENT_ID` (the bundle id: `app.nouzot.community` on prod, `app.nouzot.community.dev` on dev). Unset, nothing is sent to Apple: an account with a stored token waits `identity.apple_revoke_retry_days` (placeholder 3) past its `purge_at`, then is purged and counted as `apple_failed`. See "Turning on Apple token revocation" below.
- Health alerts (`health-watch`): `KV_ENVIRONMENT` (`dev` or `prod`), `KV_NTFY_TOPIC` (the phone channel; the topic name is its only password), `KV_NTFY_TOKEN` (optional), `KV_SENTRY_DSN` (mail and the cron monitor). A channel whose secret is unset is off. `robot-check`, and every function's warnings and errors, use `KV_ENVIRONMENT` and `KV_SENTRY_DSN` too. `KV_DEPLOY_SHA` (optional, not secret) is the commit the `health` function reports. See `docs/runbook/alerts.md`.
- Photo backup (`photo-backup`): `KV_BACKUP_B2_KEY_ID` and `KV_BACKUP_B2_KEY`, a Backblaze B2 key that opens one private bucket. Both unset, the backup is off. See `docs/runbook/photo-backup.md`.
- Web app origins (`KV_WEB_ORIGINS`, not secret; read by `send-feedback` and `unfurl-link`): the web app's addresses, separated by commas, such as `https://<web host>`, with no path. Unset, browsers can't call the functions, so in the web app a link gets no preview and feedback isn't sent; phones don't need it. See `docs/agents/functions.md`, "Rules".
- Cron caller secret (`KV_CRON_SECRET`; the cron job sends it in the `x-kv-cron-secret` header)
- Feedback to the private GitHub repo (`send-feedback`, and `feedback-erase`, which erases a deleted account's issues): `KV_FEEDBACK_GITHUB_APP_ID` (the GitHub App's id), `KV_FEEDBACK_GITHUB_INSTALLATION_ID` (its install on the private repo), `KV_FEEDBACK_GITHUB_PRIVATE_KEY` (the App's key as PKCS #8 PEM; GitHub's download is PKCS #1, so convert it once with `openssl pkcs8 -topk8 -nocrypt`), `KV_FEEDBACK_REPO` (`owner/name`, kept out of the public repo), and `KV_FEEDBACK_IP_SALT` (a random value; visitors' IP hashes). Unless the first four are set the function answers `not_configured` and admits nothing; without the salt, visitors get `not_configured` and members can still send. See "Turning on feedback" above.

# Testing and checks

Every pull request runs the same checks in CI. Run them locally before you open a PR.

| Check | Command | CI job |
| --- | --- | --- |
| ESLint, layer rules and import cycles | `npm run lint` | `lint` |
| Prettier formatting | `npm run format:check` | `lint` |
| TypeScript in every workspace | `npm run typecheck` | `typecheck` |
| Jest (app, packages, tools) | `npm test` | `test` |
| Native modules all in Expo Go at Expo Go's versions | `node tools/expo-go/check.js` (also a Jest test) | `test` |
| UI string catalogs: key parity, `{{variables}}`, unused keys; no French or Kouri-Vini words in tests, seeds or fixtures | `npm run i18n:check` | `i18n` |
| Export Android, iOS and web bundles, scan them, check bundle budget | `npm run build` | `build` |
| Migrations from zero, seed applies, pgTAP files, changed-migration check, `api` type drift | `npm run db:test` | `db` |
| Edge Functions: `deno lint`, `deno check`, `deno test` | `cd supabase/functions && deno lint && deno test --allow-read=.` | `functions` |
| Secret scan of the history of `main` and the pull request (gitleaks) | `gitleaks git --config .gitleaks.toml --ignore-gitleaks-allow --log-opts="--full-history --remerge-diff --text HEAD --" .` | `secrets` |
| Local Supabase stack starts, signs up end to end, runs the robot check whole and with Home, blocking, comments, photos, events, reports and joining broken, and posts photos in the web app with real Storage (when config, seed, migrations, `tools/local/`, the robot check or the photo code change) | `npm run local:start`, then the commands at the top of `tools/local/e2e.mjs` and `tools/local/photos.mjs` | `local-stack` (own workflow), not required |
| PR shape, judged by `main`'s copy of the gates: template headings, a proof for each acceptance criterion, UI evidence, design line, production and test line limits | `npm run pr-gates -- --body-file pr.md` | `pr-gates` (own workflow) |
| The owner's approval, for the changes in [Changes that wait for the owner](agents/owner-review.md) | `npm run pr-gates` says whether a change waits | `owner-review` (own workflow) |
| Refusal coverage and query-plan coverage (`tools/db/check-refusals.mjs`, `tools/db/check-plan-coverage.mjs`) | `npm run lint:db` (part of `npm run lint`) | `lint` |
| Sign-up and the core journeys on an Android emulator (Maestro), not required | see [Device tests](#device-tests) | `smoke` (own workflow) |
| A fix's changed tests fail on the old code, for a title that starts with `fix` | `npm run fix-proof` | `fix-proof` (own workflow) |
| What failed and passed on the same code, once a day, not required | `node tools/ci/random-failures.mjs --since 2026-12-18` | `random-failures` (own workflow) |

Merge a pull request only when all ten jobs (`lint`, `typecheck`, `i18n`, `test`, `build`, `db`, `functions`, `secrets`, `pr-gates`, `owner-review`) are green, and `fix-proof` too when it's a fix. The first eight run again on `main` after each merge, and every one of those runs finishes, so the history of `main` shows which merge broke something.
`build` fails if any one of the three platform exports fails; the log names the platform.

## Using the app as a member

`npm run member` runs the web app against a real server on your machine, and an agent or a person can
use it as any of five members from the command line. A second agent does that for every change to what
people can do (the `verify-app` skill). It is no check in CI: it finds what nobody wrote a test for, and
each thing it finds then gets one. `tools/__tests__/member.test.js` keeps its map of features complete:
a new screen without a feature fails there. It doesn't show how a phone behaves (see
[Device tests](#device-tests)).

## Tests that fail at random

A test that fails now and then with nothing wrong stops somebody's pull request, and teaches people to run checks again until they pass.

The `random-failures` workflow finds them once a day without running a test. The same code is often tested more than once: a pull request and then `main`, or a run that was started again. When a job of `ci` or `smoke` failed once and passed once on the same code, the workflow lists the tests, the device flow or the step that failed. Each one is a problem in Sentry (Issues, environment `ci`), with a count that goes up each time. The workflow's summary has the same list with a link to both runs. It can't see a test that failed on code that never ran again, or a job that was stopped before it ended.

Sentry gets them through the secret `SENTRY_DSN` of the GitHub environment `dev`, the same address as the app's. It can only send. Without it the workflow still writes its summary, and fails when there was something to send. The next look then starts from the same day.

When a test is on that list, or a check fails and then passes on the same commit:

1. Run it alone, many times: `npx jest --selectProjects <project> --runTestsByPath <file>` in a loop, and once more with every core busy.
2. Look for these causes. The test changes something before the screen has read it, as in the Directory test, where the server recovered before the first failure. The test draws a random value that can meet a fixed one, as in the feedback test. Or it counts on being fast.
3. Fix the cause, then mark the problem as resolved in Sentry. It opens again if it comes back. Don't skip the test, run the check again until it's green, or add a retry.

Jest stops a test after 30 seconds, not its usual 5 (`tools/jest/setup.js`). The limit is there for a test that hangs. On a busy machine six tests with nothing wrong took 5 to 10 seconds.

## Database tests

`npm run db:test` (`scripts/db/test-local.sh`) starts a throwaway `supabase/postgres` container (pinned by digest), applies every file in `supabase/migrations/` in order with the same runner used for hosted projects (`scripts/db/migrate.mjs --env local`), runs its `verify`, loads `supabase/tests/_helpers.sql`, and runs every `supabase/tests/*.test.sql` file. A file fails on `not ok`, on any `ERROR:`, or when the tests run differ from its plan.

- After pgTAP it runs `scripts/db/test-parallel.mjs`, which sends the same write on twelve connections at once and checks the limits that count writes (`moderation.admit`, `api.redeem_invite`). One pgTAP session can't show that. It commits, so it refuses anything but a local database.
- Without Docker, set `DATABASE_URL` to a Postgres 15+ server with pgTAP installed. The script makes a fresh database there, adds stand-ins for Supabase's roles, `auth`, Realtime's `realtime.messages`, `realtime.topic()` and `realtime.send()`, and Storage's `storage.buckets`, `storage.objects` and `storage.foldername()` (`scripts/db/local-shim.sql`, with the Realtime and Storage part in `scripts/db/storage-realtime-shim.sql`) and drops it afterwards. CI always uses the real image. With Docker (or Podman when Docker's daemon is down) the script also applies `storage-realtime-shim.sql` to the image, as `postgres` after `supabase_admin` grants it rights on those schemas, and stops if the tables are still missing unless `KV_ALLOW_TAP_SKIP=1`. `tools/db/run-tap.mjs` prints `(N tests, K skipped)` per file and fails the run when any pgTAP test skips, because a skip counts as a pass in the plan. Two skips are allowed in a list at the top of that file (they are correct on the CI image: 095 `auth.sessions`, 103 Vault). `KV_ALLOW_TAP_SKIP=1` allows every skip, for example on a `DATABASE_URL` server without Realtime or `pg_cron`.
- Migrations already on `main` can't be changed, renamed or deleted; add a new numbered file (`0002_name.sql`). The check compares with `origin/main` (`DB_BASE_REF` to change). A rename the owner approved is listed with its reason in `tools/db/migration-renames.json`.
- `npm run pre-merge` also refuses while the newest finished CI run on `main` is red (`.agents/playbooks/undo-a-merge.md`).
- The migration check fails when two migrations share a number, when a new one is not numbered above every migration on the base, or when a branch adds one while the base has some that it hasn't seen. CI runs it against main as it was when the PR's checks ran, so `npm run pre-merge` runs it again against a fresh main right before a merge.
- With `DB_TYPES_CHECK=1` (always in CI) it regenerates `packages/kernel/src/database.types.ts` for the `api` schema with the Supabase CLI and fails on any difference. The `db` job uploads the generated file as the `database-types` artifact; `npm run types:gen` writes the same file on your machine in a few seconds: it applies the migrations to a local database and runs the CLI version named in `ci.yml` from npm. `npm run types:pull` fetches CI's copy instead (it needs `gh` signed in). Never edit the file by hand.
- It compares `docs/security/access-rules.md`, the page of who can see and do what, with the database it just made, and fails on any difference. `npm run types:gen` writes that page too (`tools/db/access-rules.mjs`). When two branches both change it, merge `main` in, take either side and run `npm run types:gen` again.
- `npm run db:up` makes a local `kv_dev` database with every migration, the exemptions, pgTAP (when installed) and the helpers, on `DATABASE_URL`, Docker, or a cluster it creates in `.local/pg` from the system's Postgres. Run one file with `node tools/db/run-tap.mjs "$KV_DEV_URL" supabase/tests/<file>`.
- After migrations it applies `supabase/invariant_exemptions.sql`. Structural rules are in `000_invariants.test.sql`; see `docs/agents/sql.md`.
- `105_hidden_profiles.test.sql` reads every api view and every api function that returns a person's name or picture as another member, with a hidden profile in each, and fails if the name or picture shows. A new such function fails it until it is called there or listed as allowed with a reason.
- `npm run lint:db` fails when an api function can raise a `kv:` code that no pgTAP file naming the function tests (`tools/db/refusal-baseline.json` lists the gaps from Dec 22, 2026), and when a paged api list (rows plus a cursor or page size) is not called in a `*query_plan*.test.sql` file (`tools/db/plan-coverage-baseline.json`). Delete a baseline row when you cover it; the check tells you to.
- Each test file wraps its work in `begin; ... rollback;`. Helpers: `tests.make_account()` (a new account in `pending_age`), `tests.make_member()` (an `active` account that accepted the current rules), `tests.set_member(id)`, `tests.set_anon()`, `tests.set_service()`, `tests.reset_role()`.
- Realtime delivery and real Storage downloads are outside pgTAP; the hosted check is an owner step in `docs/security/review-2026-12.md`. The bare image has empty `realtime` and `storage` schemas (their own migrations add the rest), so `test-local.sh` adds the stand-ins before the migrations and the tests that read `realtime.messages` or `storage.objects`, such as the private-channel join policy and the claim proof policy, run in CI against them (#173). Real Realtime and Storage are still checked only in the hosted run.
- Query plans at launch size: `DATABASE_URL=... bash scripts/db/perf-baseline.sh` seeds 50,000 posts, 100,000 comments and 500 conversations (`scripts/db/perf-seed.sql`, rolled back) and prints time and buffers per feed, comments and conversation call. Test 102 runs the same seed small in CI and fails on a sequential scan.

## Edge Function tests

Functions live in `supabase/functions/<name>/` and are checked by Deno, not ESLint or Jest. See `docs/agents/functions.md` for the layout.

- `deno lint` and `deno check` cover every `.ts` file; `deno test` runs every `*_test.ts`.
- `_shared/functions_test.ts` fails if any function lacks a caller check, an `adapter.ts`, or the `serve(spec, ...)` entry, or if its `handler.ts` makes outside calls.
- Handler tests pass a fake adapter. Nothing in a Deno test touches the network or a hosted project.

## Requests that finish late

Most second review rounds were about requests: a sheet updated after it closed, a draft written back after sign-out, a like overwritten by an earlier send, the same picture fetched forty times. Make requests through `useRequestGate(accountId)` from `@kv/kernel` (`latest`, `shared`, `serial`), and test each request's late cases with `deferred()` from `tools/jest/deferred.ts`:

1. It finishes after the screen or sheet closed: nothing changes, and no error is shown or thrown. Check it with `watchGate()` from `tools/jest/watchGate.ts`: nothing renders after an unmount, so `result.current` and the screen stay the same whatever the code does. ESLint (`tests/no-assert-after-unmount`) refuses a test that only checks those.
2. It finishes after another account signed in (or after sign-out): nothing from the old account shows or is saved.
3. Two of them finish out of order: the newest one wins.
4. It is asked for twice at once: one request goes out.
5. It fails, then the person tries again: the retry goes out and the screen recovers. When it adds something and its answer was lost (`network`, `timeout`, `unknown`), the retry has the same key.
6. An optimistic change is confirmed, refused, or replaced by a refresh: the shown value ends up as the server's.

`packages/kernel/src/__tests__/requests.test.ts` shows each pattern.

## UI strings

Shown text comes from `packages/catalogs/en.json` through `<Term>`, `term()` or `t()` from `@kv/localization`; see the `i18n-strings` skill. With French, Kouri-Vini or Spanish selected and a key not in `checked.json`, text shows in English with a marker (ADR 0007).

- ESLint (`i18next/no-literal-string`) fails on literal text in JSX in apps and module components: text children and props such as `title`, `label`, `body`, `placeholder` and `*Label`. Tests are exempt.
- `t()` only takes keys that exist in `en.json`, so a wrong key fails `tsc`.
- `scripts/check-i18n.mjs` fails when `fr.json`, `lou.json` or `es.json` has a key English lacks or different `{{variables}}`, when `checked.json` lists a key with no text, or when an English key is never used outside tests. A key built from a prefix (`` `errors.${code}` ``) counts as used.
- `scripts/check-kv-text.mjs` (run by the i18n check) fails on words with French or Kouri-Vini accents, or common greetings, in tests, seeds, fixtures and smoke flows. People's names and supplied content names go in `scripts/kv-text-allow.json` with a reason; `scripts/kv-text-baseline.json` lists what was there on Dec 22, 2026.
- Agents add English keys only. `fr.json`, `lou.json`, `es.json` and `checked.json` stay empty until a qualified speaker adds checked strings. Spanish strings wait on the owner's decision whether Spanish follows the same rule.

## Test rules

- Tests run in `America/Chicago`, whatever the machine's time zone.
- `EXPO_PUBLIC_SUPABASE_*` variables are cleared before each test file.
- An unmocked `fetch`, `XMLHttpRequest` or `WebSocket` throws `NetworkCallInTest`.
  Mock it with `jest.spyOn(globalThis, 'fetch')` or use a fake client.
- `npm run test:changed` runs only tests related to files changed since `origin/main`.

## Fixes

A fix's new test has to fail on the old code. One that passes there too would not have caught the problem, and won't when it comes back.

`npm run fix-proof` checks out the branch twice in a temporary folder, once with every file that isn't a test put back as it was on `main`. It runs the tests the branch changed in both, and lists the ones that fail before and pass after. It needs one. In CI the check `fix-proof` does the same on a pull request whose title starts with `fix`, and other pull requests skip it.

- It runs Jest, pgTAP and Deno tests. Locally, pgTAP tests need Postgres with pgTAP, as `npm run db:up` does, and Deno tests need Deno.
- Test helpers, sample data, the database stand-ins and the installed packages stay as they are on the branch in both.
- It reads commits, so commit first. On a stacked branch, add `-- --base <parent-branch>`.
- A test file that can't start on the old code, because it imports something new, doesn't count. Test through what was already there.
- A security flaw goes by `.agents/playbooks/security-fix.md`: its title doesn't start with `fix`, and the output stays private.
- When no such test is possible, or it would cost more than the problem, add a line `No failing test: <why>` to the description. The check then passes, and the reviewer says whether the reason holds. An example is a limit that only breaks with parallel connections, which `scripts/db/test-parallel.mjs` shows.

## PR gates

`npm run pr-ready` runs lint, format, typecheck, the i18n check, tests and the PR gates in one go. Run it before `gh pr create`. While iterating, `npm run pr-ready -- --changed` lints, formats and runs Jest on the files changed since the base only. The full command ends with the CI jobs it does not run (`db`, `functions`, `build`, `secrets`) when the change touches what they check.
The production line limit is 1,000 changed lines in `apps/`, `packages/` and `supabase/` (generated files and tests excluded), with a warning over 250; test lines there have a limit of 2,000. Change them in `.agents/scripts/lib/pr-rules.mjs`.
- Locally the base is the branch this one is stacked on, if any (the closest unmerged remote branch in its history), else `origin/main`; `--base` overrides it. In CI it is the PR's base.
- In Claude Code, a hook (`.agents/scripts/hook-pr-description.mjs`) runs the same gates on the description before the PR opens, and refuses the call when one would fail. When it cannot read the description from the call, CI decides.
- Each row under `## Acceptance` needs a proof that a reviewer can open or run again: a file that is on the branch or a command and what it printed, in backticks, a link, or `By hand:` with what was done and seen. `npm run pr-ready` alone doesn't count, because every pull request runs it. The owner's form has the same table as `## End goal`, in plain words.
- An agent PR that changes UI needs a `Design:` line naming the part of `docs/design/README.md` it follows.
- Dependabot PRs skip the template, UI evidence and design checks; the line limits still apply.
- `npm run restack -- <parent-branch>` moves a stacked branch onto `main` after its parent merged. It refuses a dirty tree rather than stash.

## Export checks

After the export, `tools/release/check-export.js` fails the build when a bundle contains `service_role`, an `sk-` or `sb_secret_` key, a server-only variable name (any name in `.env.example` without `EXPO_PUBLIC_`, plus a fixed list), or the fake account client marker `__kv_fake_account_client__`.

It also prints each platform's JS size and fails when one grows more than `maxGrowthPercent` over the baseline in `tools/release/bundle-budget.json`. When growth is expected, run `npm run build -- --update-baseline` and say why in the PR. Sentry is in a bundle only when `EXPO_PUBLIC_SENTRY_DSN` is set, so these sizes don't include it.

## Expo Go

The app must run in Expo Go (how to: [Run it in Expo Go](setup/local.md#run-it-in-expo-go)). `tools/expo-go/check.js`, run by `tools/__tests__/expo-go.test.js` in the `test` job, reads `package-lock.json` and fails when a runtime package with native code is not in Expo Go's list for the installed SDK (`node_modules/expo/bundledNativeModules.json`), is installed at a version outside that list's range (what `npx expo install --check` reports, including a second copy that npm installed for a peer), or is one Expo Go leaves out (`expo-dev-client`, `expo-calendar`). Native code that comes with `expo` itself or with an allowed package is skipped.

- `tools/expo-go/allow-list.json` lists the exceptions, each with a reason; an entry without a reason, or for a package no longer installed, fails. Allow a module only when the app still starts and degrades in Expo Go without it.
- The root `package.json` `overrides` pin `react-native-reanimated`, `react-native-worklets` and `react-native-gesture-handler` to Expo Go's versions, because npm otherwise installs newer copies for other packages' peer ranges. Move them with the SDK on an upgrade (`npx expo install --fix`, then the overrides).
- In Jest, `isRunningInExpoGo()` from `expo` returns false (`tools/jest/setup.js`); a test of Expo Go behaviour sets it to true. App code asks `inExpoGo()` from `@kv/kernel/native`.
- Load a package that Expo Go or an older build may lack only after `hasNativeModule('<native name>')` from `@kv/kernel/native`, and outside `try`. Metro reports a `require` that fails from a press or an effect as a fatal error, so `catch` never runs; lint refuses a package `require` or `import()` inside `try`. Jest's `require` throws to the caller instead, so a test of a missing module records the fatal error and returns `undefined`, as `packages/identity/src/components/__tests__/providerAdapter.test.ts` does.

## Test tool overrides

Three root `package.json` `overrides` replace deprecated packages that only the test tools use. Remove each once its parent asks for a supported version itself:

- `glob`: Jest 30 asks for glob 13 and `test-exclude` 7 for glob 10; every glob below 14 is deprecated.
- `babel-plugin-istanbul`: `@react-native/jest-preset` brings `babel-jest` 29, which asks for version 6 (glob 7 and `inflight`). Jest 30 already uses version 8.
- `jsdom` under `jest-environment-jsdom`: Jest 30 asks for jsdom 26, which uses the deprecated `whatwg-encoding`.

npm runs no package's install script here: `.npmrc` sets `ignore-scripts=true`, which every npm version reads. `allowScripts` in `package.json` lists the packages that have one, for npm 11 and 12, which report a package that isn't listed. None needs its script: `@parcel/watcher` (from Jest) and `fsevents` (macOS only) ship a ready-built binary, and `@sentry/cli` (source maps in Expo builds) gets its binary as an optional package, such as `@sentry/cli-darwin`; its script only downloads one when that package is missing. `tools/__tests__/package-updates.test.js` fails when a new package has an install script. Read the script then: if the package works without it, add it to `allowScripts` as `false`.

ESLint stays on 9, which npm reports as unsupported: `eslint-config-expo` 58 loads `eslint-plugin-react` 7.37, which crashes on ESLint 10, and `eslint-config-expo` 59 still asks for ESLint below 10.

## Device tests

The `smoke` workflow (`.github/workflows/smoke.yml`) builds a release APK with the fake account client and runs every Maestro flow in `.maestro/` on one Android emulator: the gate flow, the six core journeys (K101), the feedback journey (FB13), the light or dark choice, reading a story and playing a video. It runs nightly when `main` changed in the last day, by hand (Actions, Smoke, Run workflow), and on PRs that change native config, the fake client or the flows. It is not required: it is a pre-release check. Screenshots of every step, a JUnit report, Maestro's per-flow command logs and, on failure, Maestro's screenshot of the failing screen and the device log are uploaded as the `smoke-screenshots` artifact (kept 14 days) on every run.

A failed nightly run opens a GitHub issue labelled `bug` (or comments on the open one) that names each failed flow, its failed step (the step's label from the flow) and Maestro's message, and lists the failure screenshots. `tools/smoke/report.js` writes that text from the run's output.

- The fake account client (`apps/mobile/src/fakeAccount.ts`) replaces Supabase when the app is built with `EXPO_PUBLIC_FAKE_ACCOUNT=1`. It signs in by email with the code `000000`, accepts the invite code `TEST-INVITE`, and keeps its seeded data in memory, so the flows need no hosted project, Google or Apple. Without the flag the bundler drops it, and the `build` job fails if its marker reaches a bundle. Its seeded data is the database the flows run against: sample posts and comments, groups (one public and open to join, `Sample Open Group`), conversations, one event (`Sample dance for device tests`, 12 going), and a second account, `member@example.com`, that signs in as Sample Member, already through the gate. It answers `send-feedback` (references numbered from `7KQ-4M2`, the same reference for the same item, the daily limits) and the feedback settings and quota reads; feedback whose text holds `[offline once]` gets the answer `network` the first time its item is sent (`FAKE_OFFLINE_MARKER`). The K99 seed (`supabase/seed.sql`) is not used here: the flows don't start the local Supabase stack.
- Each flow starts from a fresh install and signs up through `.maestro/common/sign-up.yaml`; `common/sign-in.yaml` and `common/sign-out.yaml` are shared too. Every wait has a label, which is what a failure names, and screenshots carry the flow's name, since all flows write to one folder.
- `tools/__tests__/maestro-flows.test.js` checks the flows without an emulator: each parses, uses only known commands, labels its waits, takes uniquely named screenshots, and uses only `testID`s that exist in the app.

| Flow | Journey |
| --- | --- |
| `.maestro/gate.yaml` | Sign-up (K33, K36, K59), the Home feed (K52), a post (K53), the groups list (K55) |
| `.maestro/post-and-comment.yaml` | Write a post, open it and comment on it |
| `.maestro/group-join-and-post.yaml` | Join Sample Open Group and post there |
| `.maestro/direct-message.yaml` | Two sessions: the tester writes to Sample Member, signs out; `member@example.com` reads and answers; the tester reads the answer |
| `.maestro/report-and-block.yaml` | From a comment, open Sample Member's profile, report it, block them, find them under Blocked in Settings |
| `.maestro/event-rsvp.yaml` | Open the sample event from Events and say I'm going |
| `.maestro/account-deletion.yaml` | Ask to delete the account (signs out), sign in again to the pending deletion and cancel it |
| `.maestro/feedback.yaml` | From Settings, send a problem, see its reference and find it under Your feedback; send a second with no connection, see it waiting (and counted in Settings), and send it with Send now |
| `.maestro/appearance.yaml` | In Settings, choose Dark, go back to Match my phone, choose Dark again, and open the app anew: still dark. The screenshots show the colours and the phone's own bars |
| `.maestro/article.yaml` | From News, open a story on the publisher's live page inside the app, read the comments' note, switch its language, go Back to News, and open it again in dark. It loads `https://example.com/`, so the emulator needs the internet |
| `.maestro/library-video.yaml` | From the library, press play on a YouTube video, leave with Back, and press play again in dark. YouTube's player has to load, so the emulator needs the internet. YouTube plays nothing for a machine in a data center, so whether a video plays is checked on a phone |
| `.maestro/library-podcast.yaml` | From the library, play a Spotify podcast past 34 seconds, leave with Back, and press play again in dark. It needs the internet |

- Run them locally on an Android emulator: `cd apps/mobile && EXPO_PUBLIC_FAKE_ACCOUNT=1 npx expo run:android --variant release`, then `maestro test .maestro` (or one file, such as `maestro test .maestro/event-rsvp.yaml`) from the repo root.
- Maestro's version and checksum are pinned in the workflow; change both together.

### iOS, by hand

CI does not test iOS. Before a beta build, and after a change to sign-in, the gate, one of the journeys below or native config, run these on an iPhone simulator and on one real iPhone, with a build that has the fake client: `cd apps/mobile && EXPO_PUBLIC_FAKE_ACCOUNT=1 npx expo run:ios --configuration Release`. The fake keeps its data only while the app runs, so delete the app (or reinstall) before each journey. Each journey matches the Android flow named in its heading.

**Sign up** (`.maestro/gate.yaml`)

1. On the first screen, pick a language and press Continue.
2. Press Continue with email, enter `tester@example.com`, press Send code, enter `000000`, press Continue.
3. Press the arrow in Month and pick a month (then try typing one, such as `10` or `Oct`), type a year at least 18 years back, press Continue.
4. Enter `TEST-INVITE`, press Continue.
5. Scroll the rules, press I agree.
6. Enter a name (Tester), press Save; on the suggestions step press the finish button at the bottom. You see the tabs and Home with the sample posts.

**Write a post and comment** (`.maestro/post-and-comment.yaml`)

1. Sign up as above. On Home, press the write bar, type a short post, press Send.
2. Back on Home, see the note that the post is up and the post first on Everyone.
3. Open the post, type a comment in the comment box and send it. See the comment under the post.

**Join a group and post there** (`.maestro/group-join-and-post.yaml`)

1. Sign up. Open the Community tab and find Sample Open Group in the groups list.
2. Open it and press Join. See Write appear in place of Join.
3. Press Write, type a post, press Send. Back on the group page, see the post.

**Send a direct message** (`.maestro/direct-message.yaml`)

1. Sign up. Open the Messages tab and the conversation with Sample Member (it has one unread message).
2. Type a message and send it. See it in the thread.
3. Go back, open Settings from the header, press Sign out, then Yes, sign out.
4. Sign in with `member@example.com` and `000000`. You land on the tabs as Sample Member, with no sign-up steps.
5. Open Messages: the conversation with Tester shows one unread message. Open it, read the message, answer it.
6. Sign out, sign in again with `tester@example.com` and `000000`, open the conversation and see the answer.

**Report and block** (`.maestro/report-and-block.yaml`)

1. Sign up. On Home, open the sample post about the dance at the hall.
2. Press the name on the first comment (Sample Member) to open their profile.
3. Press More, then Report. Pick Spam, press Send report. See the thank-you step with Block Sample Member.
4. Press Block Sample Member, then Block. The profile says it isn't available, with Unblock.
5. Go back to Home, open Settings and scroll to Blocked: Sample Member is listed with Unblock.

**RSVP to an event** (`.maestro/event-rsvp.yaml`)

1. Sign up. On Home, press Events. The list shows Sample dance for device tests, three days ahead, 12 going.
2. Open it. See the date and time, Sample Hall, the organizer, 12 going and I'm going.
3. Press I'm going. The button reads You're going and the count reads 13 going.

**Request and cancel account deletion** (`.maestro/account-deletion.yaml`)

1. Sign up. Open Settings from the header and press Delete account.
2. Read what happens (hidden at once, erased after 14 days, signed out), press Delete my account. You are signed out.
3. Sign in again with `tester@example.com` and `000000`. You see Your account is being deleted, with the erase date.
4. Press Cancel the deletion. You are back on the tabs.

**Send feedback** (`.maestro/feedback.yaml`)

1. Sign up. Open Settings from the header and press Send feedback under Help and feedback.
2. Press Something isn't working, write a sentence, press Check before sending, then Send publicly. You see "Thanks. The team has it." with the reference `7KQ-4M2`.
3. Press See your feedback: the item is under Sent with that reference.
4. Press Send new feedback, Something isn't working, and write a sentence that ends with `[offline once]` (the fake answers as if there were no connection, once per item). Press Check before sending, then Send publicly. You see You're offline.
5. Press See your feedback: the item waits, saved while offline. Go back: Settings shows 1 waiting to send.
6. Open Your feedback, press Send now: Review opens and nothing is sent. Press Send publicly: the thanks shows `7KQ-4M3`, and Your feedback lists both as sent.

**Light or dark** (`.maestro/appearance.yaml`)

1. In Settings, under Light or dark, press the one the phone doesn't use. The whole screen changes at once, the status bar and an open keyboard with it.
2. Close the app and open it again. It opens in the chosen mode, with no flash of the other one after the splash.
3. Press Match my phone, then switch the phone between light and dark in Control Center. The app follows.

**Read a story** (`.maestro/article.yaml`)

1. Sign up. Open the News tab and press the first story. The page (Example Domain) shows between Sample Page at the top and Like and Comments at the bottom.
2. Press Comments. The sheet says that likes and comments stay in Nouzòt. Press Close: the page is still there, not loaded again.
3. Press the other language. Its page loads. Press Back: you are on News.
4. In Settings press Dark and open the story again. Our bars are dark; the page keeps its own colours.

**Play a video** (`.maestro/library-video.yaml`)

Do this one on Android too: the emulator can't show that a video plays.

1. Open the Library tab and press Sample Story Hour. Press its picture. YouTube's player takes its place and the video plays, with sound.
2. Press the full screen button in the player and turn the phone. Leave the full screen again: on Android with Back, which stays on the resource.
3. Go to the Home Screen while it plays. The sound stops. Come back: it is paused. Then open the resource again, press play and go to the Home Screen at once: no sound starts.
4. Play it, and press YouTube's name in the player. It opens in YouTube or the browser, not over the player.
5. Turn on airplane mode, press Back, open it again and press its picture. It says that there is no connection. Turn airplane mode off and press the picture: it plays.

**Listen to a podcast** (`.maestro/library-podcast.yaml`)

Only a phone shows this. Do it on Android first.

1. Open the Library tab and press Sample Talk Show, or a real podcast on dev. Press its picture. Spotify's player takes its place, as wide as the card, and plays with sound. In dark mode no white box shows first.
2. Listen for more than 30 seconds, then move to the middle of the episode. It is the whole episode, not a preview.
3. Lock the phone, then unlock it. Go to the Home Screen and come back. Note whether the sound goes on.
4. Open another screen over it, such as a tab. The sound stops.
5. Press the show's name in the player. It opens in Spotify or the browser, not over the player.
6. Turn on airplane mode and press the picture of another podcast. It says that there is no connection.

**The keyboard**

Only a phone shows this: the tests check the room a sheet and a form screen make, not what is drawn. Do it on one iPhone and one Android phone. On Android do it in Expo Go and in a build.

1. Publish a post, open it, press More options, then Edit post, and tap the text. The sheet sits right above the keyboard. Scroll it: Save shows, and one tap on it saves.
2. On someone else's post press More options, then Report post, and tap the note. The note you are typing in shows, and Send report can be reached the same way. Tap above the sheet: it closes.
3. In Settings open Edit profile and tap the last field. It shows above the keyboard, and the screen scrolls to its end, with no empty band between the last button and the keyboard. Change the text and, with the keyboard still open, tap Save once: it saves.
4. Open a conversation and tap the message box. The box and Send sit right above the keyboard, with the newest message above them. Type ten lines: the text scrolls in its box and Send stays in view. Do the same with a comment under a post.
5. Press the write bar on Home and type a long post. The line being typed stays in view. Scroll to the end with the keyboard open: Post and Discard draft show, with no empty band above the keyboard. Do the same in Create an event, Start a group and New group chat.
6. In Settings press Send feedback, then An idea, and tap the second box. The box shows, and Check before sending sits right above the keyboard.
7. On the Library tab search for `zzz`. Clear search can be reached with the keyboard open. On the Community tab search for a letter and scroll: the last group ends above the keyboard, not behind it.

**Every journey**

- Repeat one journey with the largest text size (Settings, Accessibility, Larger Text) and one with VoiceOver on, and check that every control is reachable and named.
- On a build with real keys, check Continue with Apple once; the fake client can't stand in for Apple's sheet.

## Accessibility checklist

The elder-friendly commitments (K100) for every screen: text follows the phone's text size, touch targets are at least 44 points, contrast meets WCAG 2.1 AA, and every control has a role and a name. `tools/__tests__/a11y-audit.test.js` fails if a route under `apps/mobile/app/` has no row here, or a row names a route that is gone.

How each check is made:

- **lint**: `eslint-plugin-react-native-a11y` (iOS and Android rule sets) on every screen and component (`npm run lint`). It printed no findings at the start of the pass.
- **audit**: `tools/a11y/audit.js`, run by `tools/__tests__/a11y-audit.test.js`, reads every screen and component file. It fails on a pressable (`Animated.` ones and local wrappers such as `createAnimatedComponent(Pressable)` included) that has a press or long press, or props spread in, and no role, no name or under 44 points (no `min-h-11`/`min-w-11` or wider, and no `hitSlop` written as a number that makes up the rest); a spread counts only for the props the audit can read in it (a local object, the kit's `toggleA11y`). It also fails on `allowFontScaling`, `maxFontSizeMultiplier` or `adjustsFontSizeToFit`; on `numberOfLines` with no `a11y-allow-line-cut: <reason>` comment on its line or the line above (one mark per element, only on previews whose full text is one tap away or shown elsewhere; a mark with no line count fails too); and on text anywhere inside a box with a fixed height, by class or by a `height`/`maxHeight` in its style. A component of our own that renders a pressable, and styles defined elsewhere, are left to the render helpers in `tools/jest/a11y-helpers.ts`. The kit's `Text` and `Input` don't accept the scaling props at all.
- **render**: a Jest test renders the screen (or the module component that is the screen) and runs `unlabeledControls`, `smallTouchTargets` and `clippingRisks` from `tools/jest/a11y-helpers.ts` (`expectAccessible` runs all three). The last column names the test file. The kit's own controls are checked the same way in `packages/ui/src/__tests__/kit.test.tsx`.
- **tokens**: screens use only token classes (lint fails on a raw colour), and `packages/ui/src/__tests__/contrast.test.ts` checks every text pair at 4.5:1 and every non-text pair (field edges, switch tracks, selected chips, icons on their buttons) at 3:1, light and dark. Text pairs pass large-text 3:1 too, as they all pass 4.5:1.
- **device**: by hand on a phone, as in [Screen reader pass](#screen-reader-pass). Jest can't lay out text, so the largest text size is checked on a device: nothing clipped, overlapping or cut off.

| Screen | What it shows | Text size | Touch targets | Contrast | Labels | Render test |
| --- | --- | --- | --- | --- | --- | --- |
| `app/index.tsx` | Start: wait or error | audit, render, device | audit, render | tokens | lint, audit, render, device |  a11y-screens |
| `app/+not-found.tsx` | No screen: an unknown address goes to the start | n/a | n/a | n/a | n/a |  gate-routing |
| `app/(gate)/language.tsx` | Pick a language | audit, render, device | audit, render | tokens | lint, audit, render, device |  a11y-screens |
| `app/(gate)/sign-in.tsx` | Sign in (provider, email code) | audit, render, device | audit, render | tokens | lint, audit, render, device |  sign-in, email-code |
| `app/(gate)/age.tsx` | Age step | audit, render, device | audit, render | tokens | lint, audit, render, device |  age |
| `app/(gate)/closed.tsx` | Closed by the age step | audit, render, device | audit, render | tokens | lint, audit, render, device |  a11y-screens |
| `app/(gate)/invite.tsx` | Invite code | audit, render, device | audit, render | tokens | lint, audit, render, device |  invite-approval |
| `app/(gate)/approval.tsx` | Waiting for approval | audit, render, device | audit, render | tokens | lint, audit, render, device |  invite-approval |
| `app/(gate)/rules.tsx` | Community rules (gate) | audit, render, device | audit, render | tokens | lint, audit, render, device |  rules |
| `app/(gate)/profile.tsx` | Profile step | audit, render, device | audit, render | tokens | lint, audit, render, device |  profile-editor |
| `app/(gate)/suggestions.tsx` | Suggested pages and groups | audit, render, device | audit, render | tokens | lint, audit, render, device |  suggestions |
| `app/(gate)/deletion.tsx` | Deletion pending | audit, render, device | audit, render | tokens | lint, audit, render, device |  DeletionPending |
| `app/feedback/history.tsx` | Your feedback: waiting items (Send now, Edit, Delete with a question) and sent ones; empty state | audit, render | audit, render | tokens | lint, audit, render | FeedbackHistory, feedback-history |
| `app/feedback/index.tsx` | Help and feedback: choose a problem or an idea; both off at the daily limit | audit, render | audit, render | tokens | lint, audit, render | ChooseFeedback, feedback-write |
| `app/feedback/write.tsx` | Write a problem or an idea | audit, render | audit, render | tokens | lint, audit, render | FeedbackForm, feedback-write |
| `app/feedback/screenshot.tsx` | Check your screenshot: Remove and Done; cover and crop need a drag | audit, render | audit, render | tokens | lint, audit, render | CheckScreenshot, feedback-write |
| `app/feedback/review.tsx` | Check before you send, Sending, and a send that did not go through: offline, didn't send, daily limit, signed out, refused, may identify someone, turned off | audit, render | audit, render | tokens | lint, audit, render | ReviewFeedback, feedback-review |
| `app/feedback/sent.tsx` | Thanks, with the reference | audit, render | audit, render | tokens | lint, audit, render | FeedbackSent, feedback-review |
| `app/(app)/(tabs)/home.tsx` | Home feed | audit, render, device | audit, render | tokens | lint, audit, render, device |  home-feed |
| `app/(app)/(tabs)/news.tsx` | News | audit, render, device | audit, render | tokens | lint, audit, render, device |  NewsList |
| `app/(app)/(tabs)/community.tsx` | Community (groups) | audit, render, device | audit, render | tokens | lint, audit, render, device |  community |
| `app/(app)/(tabs)/library.tsx` | Library | audit, render, device | audit, render | tokens | lint, audit, render, device |  LibraryList |
| `app/(app)/(tabs)/messages.tsx` | Messages | audit, render, device | audit, render | tokens | lint, audit, render, device |  ConversationList |
| `app/(app)/(tabs)/events.tsx` | Events | audit, render, device | audit, render | tokens | lint, audit, render, device |  EventList |
| `app/(app)/compose.tsx` | Write a post | audit, render, device | audit, render | tokens | lint, audit, render, device |  composer |
| `app/(app)/post/[id].tsx` | A post and its comments | audit, render, device | audit, render | tokens | lint, audit, render, device |  post-detail |
| `app/(app)/actor/[id].tsx` | A profile or page | audit, render, device | audit, render | tokens | lint, audit, render, device |  profile-view, pages |
| `app/(app)/actor/edit/[id].tsx` | Edit a page | audit, render, device | audit, render | tokens | lint, audit, render, device |  pages |
| `app/(app)/actor/claim/[id].tsx` | Claim a page | audit, render, device | audit, render | tokens | lint, audit, render, device |  claims |
| `app/(app)/actor/followers/[id].tsx` | Followers | audit, render, device | audit, render | tokens | lint, audit, render, device |  profile-view |
| `app/(app)/actor/following/[id].tsx` | Following | audit, render, device | audit, render | tokens | lint, audit, render, device |  profile-view |
| `app/(app)/directory.tsx` | Page directory | audit, render, device | audit, render | tokens | lint, audit, render, device |  pages |
| `app/(app)/people.tsx` | Find people by profession | audit, render, device | audit, render | tokens | lint, audit, render |  find-people |
| `app/(app)/edit-profile.tsx` | Edit my profile | audit, render, device | audit, render | tokens | lint, audit, render, device |  profile-editor |
| `app/(app)/conversation/[id].tsx` | A conversation | audit, render, device | audit, render | tokens | lint, audit, render, device |  chat-screen, ChatThread |
| `app/(app)/group-chat/new.tsx` | New group chat | audit, render, device | audit, render | tokens | lint, audit, render, device |  new-group-chat |
| `app/(app)/group/[id].tsx` | A group | audit, render, device | audit, render | tokens | lint, audit, render, device |  group-page |
| `app/(app)/group/new.tsx` | New group | audit, render, device | audit, render | tokens | lint, audit, render, device |  new-group |
| `app/(app)/group/manage/[id].tsx` | Manage a group | audit, render, device | audit, render | tokens | lint, audit, render, device |  manage-group |
| `app/(app)/group/queue/[id].tsx` | Group review queue | audit, render, device | audit, render | tokens | lint, audit, render, device |  ReviewQueue |
| `app/(app)/group/case/[id].tsx` | Group report case | audit, render, device | audit, render | tokens | lint, audit, render, device |  CaseView |
| `app/(app)/event/[id].tsx` | An event | audit, render, device | audit, render | tokens | lint, audit, render, device |  event-post, EventDetail |
| `app/(app)/event/new.tsx` | New event | audit, render, device | audit, render | tokens | lint, audit, render, device |  new-event |
| `app/(app)/event/edit/[id].tsx` | Edit an event | audit, render, device | audit, render | tokens | lint, audit, render, device |  EventEdit |
| `app/(app)/learning.tsx` | Learning resources | audit, render, device | audit, render | tokens | lint, audit, render, device |  LibraryList |
| `app/(app)/resource/[id].tsx` | A resource | audit, render, device | audit, render | tokens | lint, audit, render, device |  ResourceDetail |
| `app/(app)/notifications.tsx` | Notifications | audit, render, device | audit, render | tokens | lint, audit, render, device |  NotificationList |
| `app/(app)/settings.tsx` | Settings | audit, render, device | audit, render | tokens | lint, audit, render, device |  settings, shell |
| `app/(app)/community-rules.tsx` | Community rules | audit, render, device | audit, render | tokens | lint, audit, render, device |  rules |
| `app/(app)/delete-account.tsx` | Delete my account | audit, render, device | audit, render | tokens | lint, audit, render, device |  DeleteAccount |
| `app/(app)/moderation/queue.tsx` | Review queue | audit, render, device | audit, render | tokens | lint, audit, render, device |  ReviewQueue |
| `app/(app)/moderation/case/[id].tsx` | Report case | audit, render, device | audit, render | tokens | lint, audit, render, device |  CaseView |
| `app/(app)/moderation/claims.tsx` | Page claims | audit, render, device | audit, render | tokens | lint, audit, render, device |  claims |
| `app/(app)/admin/index.tsx` | Admin: invites, moderators, sign-up mode | audit, render, device | audit, render | tokens | lint, audit, render, device |  Admin |
| `app/(app)/admin/log.tsx` | Admin: action log | audit, render, device | audit, render | tokens | lint, audit, render, device |  ActionLog |
| `app/(app)/admin/rules.tsx` | Admin: publish rules | audit, render, device | audit, render | tokens | lint, audit, render, device |  RulesPublisher |
| `app/(app)/admin/word-filter.tsx` | Admin: word filter | audit, render, device | audit, render | tokens | lint, audit, render, device |  WordFilterEditor |

### Screen reader pass

Do this before a beta build, on one Android phone, one iPhone and one desktop browser, for every row above (the fake account client from [Device tests](#device-tests) reaches every member screen; the admin and moderation screens need a staff account).

**Largest text size, all phones.** Android: Settings, Display, Font size at the largest, and Display size at the largest. iOS: Settings, Accessibility, Display & Text Size, Larger Text, on, at the largest. On each screen check that:
- no text is cut off, clipped at the edge or drawn over other text; the tab bar names fit inside the bar (it grows with the text size, see `TabsFromConfig`);
- the header's app name wraps instead of pushing the language and Settings buttons off the screen;
- the language switch's four buttons still read in full;
- every screen still scrolls to its last control.

**TalkBack (Android).** Settings, Accessibility, TalkBack, on. On each screen, swipe right through everything:
- every control says what it is and what it does (button, switch, checkbox, radio, tab), and its state (on, off, checked, selected);
- a post in a feed reads as one item (author, time, language, text, counts), and its actions menu (three-finger tap or the TalkBack menu, Actions) offers Like, Open author, More, Share (once `SHARE_LINKS_ON` is on) and, for a posted link, Open the link;
- a message's actions offer Report for other people's messages;
- an error says so as soon as it shows (alert), and a sheet keeps focus inside it until it closes.

**VoiceOver (iOS).** Settings, Accessibility, VoiceOver, on. The same checks as TalkBack; actions are in the rotor (Actions). Also check that the header language button reads "App language" with the current language as its value.

**Web (desktop browser).** Use a screen reader (NVDA or Narrator on Windows, VoiceOver on macOS) and the keyboard alone:
- Tab reaches every control in reading order, and each has a visible focus ring;
- each control's name and state is read (on the web the kit gives states as `aria-*`, which react-native-web passes on);
- a feed card's author, More, Like and Share (once `SHARE_LINKS_ON` is on) buttons and its link are reachable (the web has no screen-reader actions, so they are not hidden there), and Like is read as a pressed or not pressed button;
- known gaps, filed: reporting a message, and the header button's current language ([#166](https://github.com/logandelafosse/creole-community-app/issues/166)).

Record each device run (phone, system version, date, what failed) in the PR or issue that fixes what it found.

### Accessibility findings

Fixed in K100:
- On the web, checked, selected and expanded states never reached a screen reader: react-native-web 0.21 reads no `accessibilityState` at all (disabled reached it only from the `disabled` prop). The kit (`Button`, `Chip`, `SwitchRow`) and the language switch now give states as `aria-*` props (`ariaState` in `@kv/ui/native`), which React Native also turns into the state on iOS and Android. Tested in `packages/ui/src/__tests__/web-states.test.tsx`.
- On the web, a feed card's author, More, Like and Share buttons were hidden from screen readers while the actions that replace them on phones don't exist there. They are now reachable on the web; phones keep the one-item card with actions.
- The Like buttons used the `togglebutton` role, which isn't a web role. `toggleA11y` in the kit keeps it on phones and gives a button with `aria-pressed` on the web.
- Text cut to one or two lines with no way to read the rest: the app's name in the header, the write-a-post prompt, a post's author name and time, the language names in the language switch, and a page's description on the suggestions step. They now wrap.
- The tab bar kept its fixed 49-point height at any text size, so larger tab names had no room. It now grows with the text size by enough for a name on two lines (`TabsFromConfig`: 17 × (2 × scale − 1) points, 51 at twice the size); a device check confirms it.
- The token contrast test covered text only. It now covers the text pairs the screens actually use (ink on white, ink on the red tint) and non-text pairs at 3:1.

Filed:
- [#165](https://github.com/logandelafosse/creole-community-app/issues/165) (fixed): selected states shown only by a fill under 3:1. The current tab, the chosen language and the selected `Tabs` segment now also draw a `foreground` edge. The component tests in `apps/mobile/__tests__/shell.test.tsx`, `packages/localization/src/components/__tests__/Term.test.tsx` and `packages/ui/src/__tests__/kit.test.tsx` guard the classes; `contrast.test.ts` checks the token pairs.
- [#166](https://github.com/logandelafosse/creole-community-app/issues/166): on the web, reporting a message can't be reached by keyboard or screen reader, the header language button doesn't say the current language, and hints are dropped. Not blocking on phones; the web report path needs a design choice.

Needs a device: every row's large-text and screen-reader checks above. No device run has been recorded yet.

## UI screenshots

After the export, the `build` job opens the web export in Chromium (Playwright) at a phone-sized viewport, takes a light and a dark screenshot of each route in `tools/ui-evidence/routes.json`, and uploads them as the `ui-screenshots` artifact (kept 14 days). It also prints each screen's visible text as a check annotation. A page error, a screen with no text, or a screen wider than the phone fails the job. Add a route there when a PR adds a screen.

These screenshots use the build without the fake account, so most screens stop at sign-in; they catch a broken or overflowing screen, not a changed look. A PR that changes what members see shows before and after screenshots of the signed-in screens, in light and dark, in its description: `tools/ui-evidence/compare.js` takes them from two fake-account web exports, and AGENTS.md (Design) gives the steps. The PR gate wants at least four screenshots under `## Verification` when screens, components, theme tokens, styles, app config, icons or images change.

## Web app (K104)

The web app is the web export of `apps/mobile`, one page for every path (`web.output: "single"`), for signed-in members only (ADR 0012). The `build` job exports it and checks its bundle budget like the phone bundles. These tests cover what differs on the web:

- `apps/mobile/__tests__/gate-routing.test.tsx` opens every route in `apps/mobile/app/` as a signed-out visitor: only the language and sign-in screens show (and the fixed `/closed` notice when opened by its address). A new route outside the `(app)` and `(gate)` layouts fails it.
- `packages/notifications/src/components/__tests__/push.web.test.ts`: web asks for no push and stores no token.
- `packages/events/src/components/__tests__/addToCalendar.test.ts` and `packages/events/src/__tests__/calendar.test.ts`: Add to calendar downloads an RFC 5545 `.ics` file with UTC times, escaped text and folded lines.
- `packages/kernel/src/__tests__/links.test.ts`: Share uses the browser's share sheet, or copies the link.
- `apps/mobile/__tests__/web-redirect.test.ts`: Google and Apple sign-in come back to the site's origin plus `WEB_BASE_URL`.
- `tools/__tests__/prepare-web.test.js`: before a deploy, `node tools/release/prepare-web.js --host <github-pages|cloudflare-pages|netlify>` refuses an export made without the Supabase settings (it would have no gate) or with the fake account client, checks the base path, and writes the host's fallback file.

To try a deploy build locally: set `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and, for a site served below a path, `WEB_BASE_URL`; run `npm run build`, then `node tools/release/prepare-web.js --host <host>`. The files to upload are in `apps/mobile/dist/web`.

### Share links on a desktop

A share link is `https://<link domain>/<letter>/<id>` (K61, K62). On a desktop browser:

1. The browser opens the link site (K63). Its fallback page shows a generic card with no post content, and links to the app stores. While K103 is open it offers no link to the web app; if Logan says yes, it also offers "Open on the web", which goes to `https://<web app host><WEB_BASE_URL>/<post|event|group|actor>/<id>`.
2. On the web app, a signed-out visitor goes to the language screen (first visit) or sign-in. The path they opened is kept through sign-in and every gate step, and the item opens once they are through, if `content.visible_to` lets them see it.
3. A signed-in member opens the item at once.
4. Nothing about the item (title, text, author, picture) is shown to a signed-out visitor on either site.

To check by hand once the hosts exist: open a share link for a members-only post in a private window on a desktop, check the fallback page shows no post content, follow the web link if there is one, sign in with an email code, and check the post opens.

## Dependencies

Dependabot opens grouped PRs every Monday (`.github/dependabot.yml`), with releases at least a week old. A person reads each one before it merges ([Dependencies](contributing.md#dependencies)). Expo SDK packages are grouped and never jump an SDK; SDK upgrades are their own issue.


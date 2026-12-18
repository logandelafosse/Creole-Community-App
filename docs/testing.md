# Testing and checks

Every pull request runs the same checks in CI. Run them locally before you open a PR.

| Check | Command | CI job |
| --- | --- | --- |
| ESLint, layer rules and import cycles | `npm run lint` | `lint` |
| Prettier formatting | `npm run format:check` | `lint` |
| TypeScript in every workspace | `npm run typecheck` | `typecheck` |
| Jest (app, packages, tools) | `npm test` | `test` |
| UI string catalogs: key parity, `{{variables}}`, unused keys | `npm run i18n:check` | `i18n` |
| Export Android, iOS and web bundles, scan them, check bundle budget | `npm run build` | `build` |
| Migrations from zero, seed applies, pgTAP files, changed-migration check, `api` type drift | `npm run db:test` | `db` |
| Edge Functions: `deno lint`, `deno check`, `deno test` | `cd supabase/functions && deno lint && deno test --allow-read=.` | `functions` |
| Secret scan of the git history (gitleaks) | `gitleaks git --config .gitleaks.toml .` | `secrets` |
| Local Supabase stack starts and signs up end to end (when config, seed, migrations or `tools/local/` change) | `npm run local:start`, then `LOCAL_PUBLISHABLE_KEY=<key> node tools/local/e2e.mjs` | `local-stack` (own workflow), not required |
| PR shape: template headings, UI evidence, production line limit | `npm run pr-gates -- --body-file pr.md` | `pr-gates` (own workflow) |
| Sign-up flow on an Android emulator (Maestro), not required | see [Device tests](#device-tests) | `smoke` (own workflow) |

All nine jobs (`lint`, `typecheck`, `i18n`, `test`, `build`, `db`, `functions`, `secrets`, `pr-gates`) are required to merge.
`build` fails if any one of the three platform exports fails; the log names the platform.

## Database tests

`npm run db:test` (`scripts/db/test-local.sh`) starts a throwaway `supabase/postgres` container (pinned by digest), applies every file in `supabase/migrations/` in order with the same runner used for hosted projects (`scripts/db/migrate.mjs --env local`), runs its `verify`, loads `supabase/tests/_helpers.sql`, and runs every `supabase/tests/*.test.sql` file. A file fails on `not ok`, on any `ERROR:`, or when the tests run differ from its plan.

- Without Docker, set `DATABASE_URL` to a Postgres 15+ server with pgTAP installed. The script makes a fresh database there, adds stand-ins for Supabase's roles, `auth` and Realtime's `realtime.messages`, `realtime.topic()` and `realtime.send()` (`scripts/db/local-shim.sql`) and drops it afterwards. CI always uses the real image.
- Migrations already on `main` can't be changed, renamed or deleted; add a new numbered file (`0002_name.sql`). The check compares with `origin/main` (`DB_BASE_REF` to change).
- With `DB_TYPES_CHECK=1` (always in CI) it regenerates `packages/kernel/src/database.types.ts` for the `api` schema with the Supabase CLI and fails on any difference. The job log prints the generated file; commit it as is.
- After migrations it applies `supabase/invariant_exemptions.sql`. Structural rules are in `000_invariants.test.sql`; see `docs/agents/sql.md`.
- Each test file wraps its work in `begin; ... rollback;`. Helpers: `tests.make_account()` (a new account in `pending_age`), `tests.make_member()` (an `active` account that accepted the current rules), `tests.set_member(id)`, `tests.set_anon()`, `tests.set_service()`, `tests.reset_role()`.
- Storage policies and Realtime delivery are outside pgTAP; cover them in Edge Function or app tests. The bare image has an empty `realtime` schema (Realtime's own migrations add the rest), so tests that read `realtime.messages`, such as the private-channel join policy, skip there and run against the stand-ins without Docker.

## Edge Function tests

Functions live in `supabase/functions/<name>/` and are checked by Deno, not ESLint or Jest. See `docs/agents/functions.md` for the layout.

- `deno lint` and `deno check` cover every `.ts` file; `deno test` runs every `*_test.ts`.
- `_shared/functions_test.ts` fails if any function lacks a caller check, an `adapter.ts`, or the `serve(spec, ...)` entry, or if its `handler.ts` makes outside calls.
- Handler tests pass a fake adapter. Nothing in a Deno test touches the network or a hosted project.

## UI strings

Shown text comes from `packages/catalogs/en.json` through `<Term>`, `term()` or `t()` from `@kv/localization`; see the `i18n-strings` skill. With French, Kouri-Vini or Spanish selected and a key not in `checked.json`, text shows in English with a marker (ADR 0007).

- ESLint (`i18next/no-literal-string`) fails on literal text in JSX in apps and module components: text children and props such as `title`, `label`, `body`, `placeholder` and `*Label`. Tests are exempt.
- `t()` only takes keys that exist in `en.json`, so a wrong key fails `tsc`.
- `scripts/check-i18n.mjs` fails when `fr.json`, `lou.json` or `es.json` has a key English lacks or different `{{variables}}`, when `checked.json` lists a key with no text, or when an English key is never used outside tests. A key built from a prefix (`` `errors.${code}` ``) counts as used.
- Agents add English keys only. `fr.json`, `lou.json`, `es.json` and `checked.json` stay empty until a qualified speaker adds checked strings. Spanish strings wait on the owner's decision whether Spanish follows the same rule.

## Test rules

- Tests run in `America/Chicago`, whatever the machine's time zone.
- `EXPO_PUBLIC_SUPABASE_*` variables are cleared before each test file.
- An unmocked `fetch`, `XMLHttpRequest` or `WebSocket` throws `NetworkCallInTest`.
  Mock it with `jest.spyOn(globalThis, 'fetch')` or use a fake client.
- `npm run test:changed` runs only tests related to files changed since `origin/main`.

## PR gates

`npm run pr-ready` runs lint, format, typecheck, the i18n check, tests and the PR gates in one go. Run it before `gh pr create`.
The production line limit is 1,000 changed lines in `apps/`, `packages/` and `supabase/` (generated files excluded), with a warning over 250. Change it in `.agents/scripts/lib/pr-rules.mjs`.

## Export checks

After the export, `tools/release/check-export.js` fails the build when a bundle contains `service_role`, an `sk-` or `sb_secret_` key, a server-only variable name (any name in `.env.example` without `EXPO_PUBLIC_`, plus a fixed list), or the fake account client marker `__kv_fake_account_client__`.

It also prints each platform's JS size and fails when one grows more than `maxGrowthPercent` over the baseline in `tools/release/bundle-budget.json`. When growth is expected, run `npm run build -- --update-baseline` and say why in the PR.

## Device tests

The `smoke` workflow (`.github/workflows/smoke.yml`) builds a release APK with the fake account client and runs the Maestro flows in `.maestro/` on an Android emulator. It runs nightly when `main` changed in the last day, by hand (Actions, Smoke, Run workflow), and on PRs that change native config, the fake client or the flows. It is not required. Screenshots, a JUnit report and, on failure, the device log are uploaded as the `smoke-screenshots` artifact (kept 14 days).

- The fake account client (`apps/mobile/src/fakeAccount.ts`) replaces Supabase when the app is built with `EXPO_PUBLIC_FAKE_ACCOUNT=1`. It signs in by email with the code `000000`, accepts the invite code `TEST-INVITE`, and keeps one account in memory, so the flow needs no hosted project, Google or Apple. Without the flag the bundler drops it, and the `build` job fails if its marker reaches a bundle.
- `.maestro/gate.yaml` walks language, email sign-in, age, invite code, rules and the profile step (K36), then checks the Home feed (K52): the fake account's sample posts on Everyone, Following's empty view, and the write bar opening the composer.
- Run it locally on an Android emulator: `cd apps/mobile && EXPO_PUBLIC_FAKE_ACCOUNT=1 npx expo run:android --variant release`, then `maestro test .maestro/gate.yaml` from the repo root.
- Maestro's version and checksum are pinned in the workflow; change both together.

### iOS, by hand

CI does not test iOS. Before a beta build, and after a change to sign-in, the gate or native config, run these steps on an iPhone simulator and on one real iPhone:

1. Build with the fake client: `cd apps/mobile && EXPO_PUBLIC_FAKE_ACCOUNT=1 npx expo run:ios --configuration Release`.
2. On the first screen, pick a language and press Continue.
3. Press Continue with email, enter any address, press Send code, enter `000000`, press Continue.
4. Enter a birth month and a year at least 18 years back, press Continue.
5. Enter `TEST-INVITE`, press Continue.
6. Scroll the rules, press I agree, and check that the tabs show.
7. Repeat with the largest text size (Settings, Accessibility, Larger Text) and with VoiceOver on, and check that every control is reachable and named.
8. On a build with real keys, check Continue with Apple once; the fake client can't stand in for Apple's sheet.

## UI screenshots

After the export, the `build` job opens the web export in Chromium (Playwright) at a phone-sized viewport, takes a light and a dark screenshot of each route in `tools/ui-evidence/routes.json`, and uploads them as the `ui-screenshots` artifact (kept 14 days). It also prints each screen's visible text as a check annotation. A page error, a screen with no text, or a screen wider than the phone fails the job. Add a route there when a PR adds a screen.

Agent PRs that change UI review the screenshots, or the per-screen annotations when the artifact can't be downloaded, and write a line `UI screenshots: <what they show and how it was checked>` under `## Verification`. To capture locally: `npx playwright install chromium`, `npm run build`, then `node tools/ui-evidence/capture.js`.

## Dependencies

Dependabot opens grouped PRs every Monday (`.github/dependabot.yml`). Expo SDK packages are grouped and never jump an SDK; SDK upgrades are their own issue.


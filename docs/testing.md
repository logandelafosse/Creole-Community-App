# Testing and checks

Every pull request runs the same checks in CI. Run them locally before you open a PR.

| Check | Command | CI job |
| --- | --- | --- |
| ESLint, layer rules and import cycles | `npm run lint` | `lint` |
| Prettier formatting | `npm run format:check` | `lint` |
| TypeScript in every workspace | `npm run typecheck` | `typecheck` |
| Jest (app, packages, tools) | `npm test` | `test` |
| Export Android, iOS and web bundles, scan them, check bundle budget | `npm run build` | `build` |
| Secret scan of the git history (gitleaks) | `gitleaks git --config .gitleaks.toml .` | `secrets` |
| PR shape: template headings, UI evidence, production line limit | `npm run pr-gates -- --body-file pr.md` | `pr-gates` (own workflow) |

All six jobs (`lint`, `typecheck`, `test`, `build`, `secrets`, `pr-gates`) are required to merge.
`build` fails if any one of the three platform exports fails; the log names the platform.

## Test rules

- Tests run in `America/Chicago`, whatever the machine's time zone.
- `EXPO_PUBLIC_SUPABASE_*` variables are cleared before each test file.
- An unmocked `fetch`, `XMLHttpRequest` or `WebSocket` throws `NetworkCallInTest`.
  Mock it with `jest.spyOn(globalThis, 'fetch')` or use a fake client.
- `npm run test:changed` runs only tests related to files changed since `origin/main`.

## PR gates

`npm run pr-ready` runs lint, format, typecheck, tests and the PR gates in one go. Run it before `gh pr create`.
The production line limit is 1,000 changed lines in `apps/`, `packages/` and `supabase/` (generated files excluded), with a warning over 250. Change it in `.agents/scripts/lib/pr-rules.mjs`.

## Export checks

After the export, `tools/release/check-export.js` fails the build when a bundle contains `service_role`, an `sk-` or `sb_secret_` key, a server-only variable name (any name in `.env.example` without `EXPO_PUBLIC_`, plus a fixed list), or the fake account client marker `__kv_fake_account_client__`.

It also prints each platform's JS size and fails when one grows more than `maxGrowthPercent` over the baseline in `tools/release/bundle-budget.json`. When growth is expected, run `npm run build -- --update-baseline` and say why in the PR.

## UI screenshots

After the export, the `build` job opens the web export in Chromium (Playwright) at a phone-sized viewport, takes a light and a dark screenshot of each route in `tools/ui-evidence/routes.json`, and uploads them as the `ui-screenshots` artifact (kept 14 days). It also prints each screen's visible text as a check annotation. A page error, a screen with no text, or a screen wider than the phone fails the job. Add a route there when a PR adds a screen.

Agent PRs that change UI review the screenshots, or the per-screen annotations when the artifact can't be downloaded, and write a line `UI screenshots: <what they show and how it was checked>` under `## Verification`. To capture locally: `npx playwright install chromium`, `npm run build`, then `node tools/ui-evidence/capture.js`.

## Dependencies

Dependabot opens grouped PRs every Monday (`.github/dependabot.yml`). Expo SDK packages are grouped and never jump an SDK; SDK upgrades are their own issue.

Later issues add jobs here: `db`, `functions`, `i18n`, `smoke`.

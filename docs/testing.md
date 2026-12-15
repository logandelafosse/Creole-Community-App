# Testing and checks

Every pull request runs the same checks in CI. Run them locally before you open a PR.

| Check | Command | CI job |
| --- | --- | --- |
| ESLint, layer rules and import cycles | `npm run lint` | `lint` |
| Prettier formatting | `npm run format:check` | `lint` |
| TypeScript in every workspace | `npm run typecheck` | `typecheck` |
| Jest (app, packages, tools) | `npm test` | `test` |
| Export Android, iOS and web bundles | `npm run build` | `build` |

All four jobs (`lint`, `typecheck`, `test`, `build`) are required to merge.
`build` fails if any one of the three platform exports fails; the log names the platform.

## Test rules

- Tests run in `America/Chicago`, whatever the machine's time zone.
- `EXPO_PUBLIC_SUPABASE_*` variables are cleared before each test file.
- An unmocked `fetch`, `XMLHttpRequest` or `WebSocket` throws `NetworkCallInTest`.
  Mock it with `jest.spyOn(globalThis, 'fetch')` or use a fake client.
- `npm run test:changed` runs only tests related to files changed since `origin/main`.

Later issues add jobs here: `db`, `functions`, `i18n`, `secrets`, `pr-gates`, `smoke`.

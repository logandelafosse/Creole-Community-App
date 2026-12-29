# AGENTS.md

The rules for people and agents working in this repo. `CLAUDE.md` points here. Vocabulary is in `CONTEXT.md`; product intent is in `PRODUCT.md`; review standards are in `REVIEW.md`.

## What this is

A community app for Louisiana Creole people and Kouri-Vini learners: Expo SDK 58 (iOS, Android, web), Expo Router, React Native Reusables on NativeWind, and Supabase (Postgres, Auth, Storage, Edge Functions).

## Invariants

These five rules are the same in `AGENTS.md`, `REVIEW.md`, and the pstack setup. A test fails if they drift.

<!-- invariants:start -->

1. **Layers.** A package imports only lower layers, through `@kv/<name>` or `@kv/<name>/native`, as `docs/architecture/layers.json` says. A lower module learns about a higher one only through a registry row or a `domain_events` row.
2. **`content.visible_to`.** Every read of posts goes through `content.posts_visible`, which applies `content.visible_to`. No screen, view, or module re-implements visibility.
3. **`moderation.admit`.** Every write RPC calls `moderation.admit` first, unless `kernel.invariant_exemptions` lists it with a reason.
4. **`domain_events`.** A state change that another module may care about writes a `domain_events` row through `kernel.emit` in the same transaction. Payloads carry IDs, never text content.
5. **Kouri-Vini rule.** Never write, complete, or invent Kouri-Vini or French text: not in catalogs, seed data, notification templates, store listings, or tests. Add the key in English only and leave `fr` and `lou` empty.

<!-- invariants:end -->

## Layout

- `apps/mobile/app/`: Expo Router routes. Screens are shallow: validate input, call one module function, navigate. Screens never import `@supabase/*`.
- `packages/<module>/src/index.ts`: platform-neutral API client, hooks, and types. No `react-native` import.
- `packages/<module>/src/native.ts` and `src/components/`: the module's React Native components.
- `packages/ui`: the UI kit. `packages/catalogs`: string catalogs (English source).
- `supabase/migrations/`, `supabase/tests/` (pgTAP), `supabase/functions/` (Edge Functions).
- `README.md` and the pages directly in `docs/` (all but `testing.md`): docs for outside developers, in the Google developer documentation style. Update them in the PR that changes what they describe; `tools/__tests__/dev-docs.test.js` checks their links and paths.
- Hand-drawn diagrams in the docs: when a change alters what one shows (an account's states, who sees what, the path of a photo, a message, an event or a merge, or a code pattern in `docs/patterns.md`), redraw it in the same PR. When a change adds a path like these, draw it. Keep a diagram to one idea and narrow enough for a phone, and look at it rendered. In `docs/`, the comment above each one names the code it was drawn from; `tools/__tests__/diagrams.test.js` fails when that code changes, and says what to do. Compare the two before you write the new hash. The overview in `README.md` has no hash: check it when a part of the system comes or goes.
- `docs/adr/`: decisions. `docs/agents/`: domain rules, SQL conventions, Edge Function layout (`functions.md`), tracker rules, session facts. `docs/architecture/layers.json`: the layer map. `docs/architecture/map.md`: the whole app, drawn from the code.

## Read and write paths

- Reads go through views in the `api` schema. Read views over module tables are `security_invoker`, so RLS applies to the caller.
- Writes go through RPCs in the `api` schema that call a module function: `security definer`, `set search_path = ''`, executable by `authenticated` only. The function reads the caller from `auth.uid()` and never takes an account ID from the client.
- Client code never calls `.insert`, `.update`, `.upsert`, or `.delete` on a table.
- Thresholds live in `kernel.config` under the owning module's namespace, not in code.
- Edge Functions exist only where a secret or an outside call is needed. They hold no rules: each calls `api` RPCs for its database reads and writes, and the rules stay in the database.
- Every cron job and outside sync writes `kernel.job_runs` and gets an `ops.expectations` row (owner and `docs/runbook/` page); every queue gets a backlog row (kind `queue`); all in the same PR. Health-check thresholds live in `ops.expectations`, not `kernel.config`. `api.health_checks()` reads the rows; `docs/runbook/README.md` lists them.

## Workflow

1. Pick the next issue in build order (K-codes in the plan). One PR per issue.
2. The build session coordinates and does not implement. For each issue it starts a `coding-specialist` agent with a short brief: the K-code, the issue text, the spec sections it needs (by path and line), the files to touch, and the tests to add.
3. The coding agent reads what the brief names first and searches only for what the brief leaves out. It reads several files or ranges in one command, not one per turn, and runs independent reads, searches and checks together in one turn.
4. Tests first: the coding agent writes the tests from the issue's acceptance criteria before the code and shows them failing once. Tests go next to the change: Jest for TypeScript, pgTAP for SQL, Deno tests for Edge Functions.
5. Run `npm run pr-ready` before `gh pr create`. It ends with the CI checks it did not run. Before handing off, the coding agent walks the "Always blocking" and "Always check" lists in `REVIEW.md` against its diff. It reports what it changed, what it ran, and what each check printed. The coordinator keeps that report, not the file contents.
6. PR description follows `.github/pull_request_template.md`, or `.github/PULL_REQUEST_TEMPLATE/owner-review.md` when the change waits for the owner (`npm run pr-gates` says which). Each acceptance criterion has a row with its proof, and one without a proof fails the gate.
7. Before the PR opens, the coordinator starts a `reviewer` agent on the branch. Its report ends with a verdict and the line `Reviewed change:`, and both go under `## Verification`. The check `reviewed` is green only while that line fits the code, so every later push needs a second review and its new line, a small one too. Merging `main` in keeps it, unless `main` changed the lines around yours. Only the reviewer runs `npm run reviewed`. Blocking and Major findings go to a `fixer` agent, with only those findings and the files and lines they name, not the whole issue. The second review checks only those findings and the diff since the first review.
8. Merge only when the reviewer passes the PR and every check is green. `owner-review` stays open until the owner presses Approve on GitHub, for the four kinds of change he chose and every audit fix (`docs/agents/owner-review.md`). Never press it for him. Right before merging, run `npm run pre-merge` on the PR's branch. It fails while main's own checks are red: then nothing merges but the repair (`.agents/playbooks/undo-a-merge.md`). It also fails when main gained a migration numbered the same or higher since CI ran. Then merge main in, renumber, push, and wait for CI again.

### Playbooks

Before you start, open the playbook for the kind of work, then this repo's add-on. The playbooks are in `node_modules/open-pstack/plugin/skills/poteto-mode/playbooks/` (after `npm ci`), the add-ons in `.agents/playbooks/`. [How to use them](docs/agents/pstack.md#using-a-playbook) says what to skip. The rules on this page win, except that `security-fix.md` wins for a security flaw whose fix isn't out yet.

| The work | Playbook | Add-on |
| --- | --- | --- |
| Add or change something a member, a moderator or a module can do | `feature.md` | `feature.md` |
| Fix something merged that doesn't do what it should | `bug-fix.md` | `bug-fix.md` |
| Fix a security flaw in something merged | none in pstack | `security-fix.md` |
| Plan more than one pull request | `multi-phase-plan.md` | `multi-phase-plan.md` |
| Answer a question about the code, with no change | `investigation.md` | |
| Change the structure and keep the behavior | `refactoring.md` | |
| Make something measurably faster | `perf-issue.md` | |
| Try two or three versions of a screen before building one | `prototype.md` | |
| Open the pull request, at the end of any of these | `opening-a-pr.md` | `opening-a-pr.md` |
| Follow an open pull request until it could merge | `babysit.md` | `babysit.md` |
| Merge it | `shipping.md` | `shipping.md` |
| Repair a red `main`, or take back a merge that does harm | none in pstack | `undo-a-merge.md` |

### Agents

- Start agents only by their names in `.agents/agents/` (`coding-specialist`, `fixer`, `reviewer`, `explore`, `general`), never as a general-purpose agent. Each named agent loads only the tools it lists, which keeps its starting context small.
- The build session starts in the repo root so that `.claude/agents/` loads. Its first step is to check that the named agents are available. If they aren't, it says so in its next report and carries on with general-purpose agents.

### Waiting on CI

- Subscribe to the PR's activity and end the turn, or run one blocking command that waits for every check and prints the results. Never sleep and poll across several turns.
- While CI runs, prepare the next issue's brief.
- Once a PR has passed review and only its checks are left, the coordinator may start the next issue's coding agent on a fresh branch from `main`, if the next issue touches none of the same files. Merges still go in build order. If the open PR's checks fail, fix it before starting another issue.
- When a check fails, read only the failing job's log lines, not the whole log.

Production lines (`apps/`, `packages/`, `supabase/`, excluding generated files and tests) are limited to 1,000 per PR; over 250 gets a warning. Test lines there have their own limit of 2,000.

- Size the issue in the brief. If it would change more than about 600 production lines, the coordinator splits it into issues before coding starts, rather than after a gate fails.
- A PR built on another open PR's branch is stacked. `npm run pr-gates` finds the parent itself. After the parent merges, `npm run restack -- <parent-branch>` moves the branch onto `main`; it refuses a dirty tree instead of stashing.

### A new coordinator per arc

- In Claude Code, a hook (`.agents/scripts/hook-context-budget.mjs`) tells a session when its context passes 200,000 tokens, because every call re-reads all of it. Finish the step, write what is done, open and decided on the issue you are on, and carry on with the same arc in a fresh session. It never blocks a tool; `CONTEXT_BUDGET_TOKENS` changes the budget.
- One build session coordinates one arc of the plan. When the arc's last PR merges, the coordinator copies `docs/agents/handover/TEMPLATE.md` to `docs/agents/handover/arc-<n>.md`, fills it in, merges it in its own PR, and stops.
- A fresh build session starts the next arc. Before its first brief it reads `AGENTS.md`, the newest handover file and the next arc's issues, and nothing else. Git history and the issue tracker hold the rest.

## Checks

| Command | What it runs |
| --- | --- |
| `npm run lint` | ESLint (layer rules included), cycle check |
| `npm run typecheck` | `tsc --noEmit` in every workspace |
| `npm test` | Jest in every project |
| `npm run format:check` | Prettier |
| `npm run pr-ready -- --changed` | While iterating: lint, format and Jest on changed files, typecheck, i18n and the database checks |
| `npm run lint:db` | Every `kv:` refusal has a pgTAP test; every paged list has a query-plan test (part of `npm run lint`) |
| `npm run member` | Uses the real app like a member, against a real server on this machine (`verify-app` skill) |
| `npm run db:up` | A local database with every migration, for ad-hoc queries and single pgTAP files |
| `npm run types:gen` | `database.types.ts` and `docs/security/access-rules.md` (who can see and do what) from the branch's migrations, on this machine (no Docker needed); `pr-ready` checks both. `types:pull` takes the types from the branch's CI `db` job instead. Never edit either file by hand |
| `npm run map` | `docs/architecture/map.md`, the whole app on one page, from the code. A new package or Edge Function needs a row in `docs/architecture.md`, an outside service a row in `docs/integrations.md`, and a timed job or a service's signs an entry in `docs/architecture/map.json`. It says what is missing, and `npm test` fails until then |

`docs/testing.md` lists every check and its CI job.

## Design

Every screen and component follows the approved design in `docs/design/README.md`: rounded white cards on a warm ground, pill controls, the flag colours as small accents, Atkinson Hyperlegible and Bricolage Grotesque.

- Build screens from the `@kv/ui` kit and the token classes (`bg-card`, `text-foreground`, `rounded-card`, `font-heading`). Where a class can't go, such as navigation options, use `color()`, `fonts` and `softShadow` from `@kv/ui`.
- No hex colours, font names, font weights or one-off radii in screens. Lint fails on a raw colour.
- If a screen needs something the kit doesn't have, add or change the kit component, not the screen.
- A UI PR's description has a line `Design: <the part of the design it follows, and any place it couldn't>`. The PR gate checks for it.
- A PR that changes what members see shows it: before and after screenshots, in light and dark, under `## Verification`. That covers screens, kit components, theme tokens (`packages/ui/tailwind.config.js`), styles, app config, icons and images, even when the diff is only a few values. The PR gate wants at least four screenshots for those files, shown as images or linked as https addresses of image files (each address counts once; some agent sessions can't send image tags to GitHub); `No UI change: <reason>` is only for a change no member can see, such as a test id, and never for theme, style or image files. Add a short video when the change moves or animates.
  1. Build the web export with the fake account twice: on `main` (before) and on the PR's branch (after), each with `EXPO_PUBLIC_FAKE_ACCOUNT=1 npx -w @kv/mobile expo export -p web --output-dir <dir>`.
  2. Run `node tools/ui-evidence/compare.js <before> <after> <out> [screen ...]`. It signs up through the fake gate, opens each screen and saves `before/` and `after/` in light and dark. Where `npx playwright install chromium` can't download a browser, set `CHROMIUM_PATH` to one (`npm i --prefix /tmp/chromium @sparticuz/chromium`, then its `executablePath()`).
  3. Before opening the PR, push the `out` folder to the `pr-screenshots` branch (it holds only PR images, never merged) under the name the script prints, and paste the markdown it prints into the description.

## Requests in hooks and screens

- Make requests through `useRequestGate(accountId)` from `@kv/kernel`: `latest` for reads that can be superseded, `shared` for the same read asked by several rows, `serial` for taps that send in order. It drops results after the screen closes or another account signs in.
- A form that adds something each time it is sent (a post, a message) sends through `useSendKey()` from `@kv/kernel/native`, so a second try after a lost answer adds nothing (`docs/architecture.md`, "Weak connections"). A new call that adds something takes a `key` (`docs/agents/sql.md`) and joins `ADDS` in `packages/kernel/src/timeLimit.ts`.
- Don't call `setState` synchronously in an effect body (the `react-hooks` lint rule fails). Derive the value during render, set it in the request's callback, or key the component so it remounts with the new value.

## Kouri-Vini and French text

The interface ships in English only until a qualified speaker supplies checked strings. Choosing French, Kouri-Vini or Spanish shows English with a marker. Never machine-translate, guess, or complete a Kouri-Vini or French label. Content names supplied by Jou Jòrdi or Nouzòt are data and are shown as supplied.

## Things that need a person

Auth configuration, RLS policies, existing migrations, the files in `.agents/scripts/lib/protected.mjs` (workflows, the gates and guards, CI's check scripts, `kernel.invariant_exemptions`, the pstack version, the code owners file), the commands CI runs from a `package.json`, Dependabot's pull requests (`docs/contributing.md`, "Dependencies"), app store consoles, and paid services. Agents never create a hosted project or an account, and never add, read, print or ask for a secret.

### Hosted projects and builds

Agents run the migrations, functions, library load, join codes and app builds from the cloud, so that Logan needs no command on his computer (his ask, 2026-12-27). `docs/agents/hosted-jobs.md` says how; read it before you touch a hosted project.

- Dev: when the task needs it, from what is on `main`.
- Live: change something only after Logan says yes to that job in his own words, each time. He alone approves its run on GitHub.
- Migrations and functions go through the **Hosted project** workflow, never through a Supabase connector's `apply_migration` or `deploy_edge_function`.
- Join codes: only when Logan asks, shown to him alone, never in a log, an issue or a pull request.

## Planning

Work is planned in Linear (team Bioready, project "Louisiana Creole community app"). Bugs go to GitHub Issues, with a grade from P1 to P3 that says what is worth fixing (`docs/agents/severity.md`). A security flaw goes to neither until its fix is out. See `docs/agents/issue-tracker.md`.

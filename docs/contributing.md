# Contributing

This document describes how to make a change to the Nouzòt app and get it merged. It assumes that you can already run the app. If you can't, start with [Getting started](getting-started.md).

## Before you begin

- **Ask first.** Work is planned in a private tracker, so you can't see what's already in progress. Before you write code for anything larger than a small fix, open a [GitHub issue](https://github.com/logandelafosse/Creole-Community-App/issues) that says what you want to change and why.
- **Check the license.** The repository doesn't have one yet. If that matters to you or your employer, ask in the issue before you contribute.
- **Keep private details out.** Issues and pull requests are public. Leave out email addresses, invite codes, and anything about a member.

If you want to report a security problem, see [Report a security problem](data-and-security.md#report-a-security-problem).

## Rules that every change follows

Five rules hold the design together. The exact wording is in [AGENTS.md](../AGENTS.md#invariants), and in short they are:

1. A package imports only from lower layers.
2. Every read of posts goes through `content.posts_visible`.
3. Every write calls `moderation.admit` first, unless it's on the list of exceptions.
4. A change that another module may care about writes an event, and the event holds IDs only.
5. Nobody invents Kouri-Vini or French text.

Tests check most of them, and reviewers check the rest. For the reasons, see the [design decisions](adr).

## Make a change

1. Fork the repository, and create a branch from `main`.
2. Write the tests first, next to the code: Jest for TypeScript, pgTAP for SQL, and Deno tests for Edge Functions.
3. Make the change.
4. While you work, check only what you changed:

   ```sh
   npm run pr-ready -- --changed
   ```

5. Before you open the pull request, commit your work and run the full set:

   ```sh
   npm run pr-ready
   ```

`npm run pr-ready` covers lint, formatting, types, text catalogs, Jest, and the size limits. Some changes need one more command:

| If you changed | Also run | You need |
| --- | --- | --- |
| `supabase/migrations/` or `supabase/tests/` | `npm run db:test` | Docker or Podman, and the `psql` client |
| `supabase/functions/` | `cd supabase/functions && deno lint && deno test --allow-read=.` (CI also runs `deno check`) | [Deno](https://deno.com/) 2 |
| Packages, assets, or app configuration | `npm run build` | Nothing more |

For what each check does, see [Testing and checks](testing.md).

## Rules by area

### Database

- Never edit a migration that's on `main`. Add a file with the next number.
- Put limits and time periods in `kernel.config`, not in code.
- Test each new write function for the allowed path and for every way it can refuse.
- If you change a function or view in `api`, the generated types change too. After the database tests pass, the `db` job in CI makes the new file and saves it as the `database-types` artifact. The job then fails because the file in your branch is out of date. Download it from the job's run page, copy it over `packages/kernel/src/database.types.ts`, and commit it. Don't edit that file by hand. If your branch is in the main repository, `npm run types:pull` does this for you.

For the conventions and a template, see [SQL conventions](agents/sql.md).

### Screens

- Build screens from the components in `@kv/ui`, and use its color and font tokens. Lint fails on a raw color.
- Give every control a role and a label, and make it at least 44 points in size.
- Make requests through `useRequestGate`, so that a late answer doesn't appear on the wrong screen.

For the design, see the [design rules](design/README.md). For accessibility, see the [Accessibility checklist](testing.md#accessibility-checklist).

### Edge Functions

- Put calls to outside services in `adapter.ts`, and keep rules in the database.
- Write logs with IDs and codes only.

For the layout and rules, see [Edge Functions](agents/functions.md).

### Dependencies

Use `npm ci` to install. The app must run in Expo Go, so a test checks every package with native code. The few exceptions are in `tools/expo-go/allow-list.json`. See [Expo Go](testing.md#expo-go).

Installing runs no package's own install script, because `.npmrc` turns them off. If you add a package that has one, a test fails until you write it down. See [Test tool overrides](testing.md#test-tool-overrides).

Dependabot opens pull requests for updates every Monday, and offers a release only after it's a week old. Security updates don't wait. A person reads each of these pull requests before it's merged, even when every check is green: what changed, who published it, and whether the package has a new install script. Coding agents don't merge them.

Two versions aren't covered by Dependabot. Move them by hand, to a release that's at least a week old:

- The Expo command line, `EAS_CLI` in `tools/app/app-lib.mjs`
- The imports in `supabase/functions/deno.json`, together with `deno.lock`. See [Edge Functions](agents/functions.md#checks).

The `open-pstack` package holds the steps that coding agents follow, so a new version changes how they work. Dependabot offers it alone, without its patch releases, and its pull request waits until the owner has agreed to the version. See [Changing the version](agents/pstack.md#changing-the-version).

## Language rules

These rules apply to everyone, including coding agents:

- Add interface text in English only, in `packages/catalogs/en.json`.
- Don't add French, Kouri-Vini, or Spanish text to the other catalogs. Leave the new keys out. The app shows the English text for a missing key.
- Never use machine translation or a language model for these languages, not even in a test or an example.

Qualified speakers supply that text. If you're one and want to help, open an issue. For the reasons, see [ADR 0007](adr/0007-kouri-vini-terms.md).

## Open a pull request

1. Push your branch to your fork, and open a pull request against `main`.
2. Use a title like the ones in the history, such as `feat(content): offer Spanish as the language of a post or event`.
3. Fill in every section of the template. A check fails if one is empty, or if a row under **Acceptance** has no proof. In the comment at the top, put your GitHub issue number.
4. If members can see the change, add screenshots from before and after, in light and dark mode, under **Verification**. For a tool that takes them, see [UI screenshots](testing.md#ui-screenshots).

Keep pull requests small, with one topic in each. A check warns above 250 changed lines of production code and fails above 1,000. Test code has its own limit of 2,000 lines.

## Checks and review

CI runs these jobs on every pull request: `lint`, `typecheck`, `i18n`, `test`, `build`, `db`, `functions`, `secrets`, `pr-gates`, and `owner-review`. If the title starts with `fix`, `fix-proof` checks that a test you changed fails without your fix ([Fixes](testing.md#fixes)). Changes to the local stack, the seed data, or migrations also run `local-stack`, and changes to the app configuration, the stand-in account, or the device tests also run `smoke`. Those two aren't required. A failed job links to its log.

Reviewers use [REVIEW.md](../REVIEW.md), which lists what blocks a merge. Read it before you open the pull request, because most comments come from it.

These changes need the owner's review:

- Row-level security policies
- Workflows in `.github/workflows/`, and the scripts that decide what may merge: the gates and guards in `.agents/scripts/`, `.claude/settings.json`, `scripts/check-*.mjs`, `tools/db/check-*.mjs`, `tools/ci/fix-proof*`, `.gitleaks.toml`, `.gitleaksignore`, `.npmrc`, and the workspaces and commands CI runs from a `package.json`
- Migrations that already exist
- The list of functions that may skip `moderation.admit`
- Sign-in configuration
- Package updates from Dependabot (he merges these himself)

For all but the package updates, use the form in `.github/PULL_REQUEST_TEMPLATE/owner-review.md` and fill in every part. The check `owner-review` then waits until the owner approves on GitHub. For the full list and what happens, see [Changes that wait for the owner](agents/owner-review.md). Both that check and `pr-gates` run `main`'s copy of the rules, so a change to a gate counts only once it is merged.

The check `reviewed` stays red until a reviewer has passed exactly the code that is there, and turns red again after a push. If you're not a maintainer, leave it: a maintainer has the review done and adds its two lines to your description.

A pull request is merged when the review passes and every required job is green. It's squashed into one commit.

## Coding agents

Much of this project is written by coding agents, and they follow the same rules. If you use one, point it to [AGENTS.md](../AGENTS.md). You're responsible for what it writes.

A hook, `.agents/scripts/hook-guard-paths.mjs`, checks the protected files while an agent works: the files in `.agents/scripts/lib/protected.mjs`, generated types, and migrations that already exist. It gives the same answer from any folder and any worktree. `.claude/settings.json` runs it for edits and for `Bash` calls, so it also refuses a shell command that plainly writes one of them, such as a redirect, `sed -i`, `cp`, `mv`, or `rm`. The `pr-gates` job checks the files that a pull request changes.

If your branch name starts with `claude/`, `agent/`, `codex/`, or `opencode/`, the `pr-gates` job asks for more when you change screens or styles: at least four screenshots, and a line that starts with `Design:`. If no member can see the change, write `No UI change: <reason>` instead of adding screenshots. That doesn't work for theme, style, or image files. For the details, see [Design](../AGENTS.md#design).

# pstack setup

pstack is the agent workflow for this repo. The repo rules outrank it: when pstack and `AGENTS.md` disagree, `AGENTS.md` wins and the conflict is reported in the PR.

It comes as an npm package, [`open-pstack`](https://github.com/michael-denyer/pstack-claude), the Claude Code version of [Cursor's pstack](https://github.com/cursor/plugins/tree/main/pstack). `npm ci` puts it in `node_modules/open-pstack/plugin/`, in the cloud and on a computer alike. Agents read its files from there. Nothing installs the plugin, runs its installer or turns on its hooks.

## Using a playbook

A playbook is a list of steps for one kind of work.

1. Find the work in the table in `AGENTS.md` ("Playbooks") and open the playbook: `node_modules/open-pstack/plugin/skills/poteto-mode/playbooks/<name>.md`. If the file isn't there, run `npm ci`.
2. Open this repo's add-on, if the table names one, in `.agents/playbooks/`. It says what to put before, after or in place of a step, which it quotes. Where the two differ, the add-on wins. A row with "none in pstack" has only this repo's own playbook, and you follow that.
3. Put the steps on the task list. A step you leave out stays there with its reason.

The playbooks name things this repo has its own version of:

| The playbook says | Here |
| --- | --- |
| A subagent, `poteto-agent`, or "your configured model" | The agents in `.agents/agents/`: `coding-specialist` and `fixer` write, `reviewer` reviews, `explore` and `general` read. They run on the session's own model |
| The driver skill, "the matching surface" | The `verify-app` skill for screens and for what people can do (it uses the real app as a member, with a map of features), a local database for SQL, a Deno test for a server function |
| Another skill, such as **architect**, **how** or **why** | `node_modules/open-pstack/plugin/skills/<name>/SKILL.md` |
| Rebase | Never on a branch that is pushed. Merge `main` in. A stacked branch moves with `npm run restack` |
| Reproduce it "until it fires" | If it doesn't happen on `main`, or it's already fixed, stop and report that. Don't build a bug to fix |
| "Non-negotiables", "the Subagents section", "the Models section" | This table and `AGENTS.md` |
| **figure-it-out**, for large work | The multi-phase-plan playbook |
| `/deslop`, **no-comments**, **unslop** | Skip them. Lint, Prettier and `REVIEW.md` do this here |
| Never block on the human, "just do it" | Reversible work on a branch only. What needs the owner's yes in `AGENTS.md` and `docs/agents/` still does |

Don't load the `poteto-mode` skill itself. It tells agents to act on outside tools without asking.

## Which playbooks

| Use | Playbooks |
| --- | --- |
| With an add-on | feature, bug-fix, multi-phase-plan, opening-a-pr, babysit, shipping |
| As they are | investigation, refactoring, perf-issue, prototype |
| This repo's own, in `.agents/playbooks/` | security-fix, undo-a-merge |
| Not without the owner's yes | The rest. `autonomous-run` and the autopilots start work and merges without a person. `worktree-cleanup` deletes folders. `session-pickup` and `pause-safely` keep notes on one computer, where `docs/agents/handover/` keeps them for everyone |

## Changing the version

`package.json` names one exact version. `.agents/pstack.json` holds that version, its fingerprint on npm and a hash of the files agents read. Only the owner decides about that file, because these files tell agents what to do. To move to a new version:

1. Read what changed in the playbooks and skills this page names.
2. In a pull request of its own, change the version with `npm install --save-exact -D open-pstack@<version>`, then `.agents/pstack.json`. The edit guard refuses agents that file, so the owner makes that edit. `npx jest --selectProjects tools --testPathPatterns pstack` prints the new values.
3. Read each step that an add-on quotes again, even when the test passes. The test only sees that the quoted words are still there.
4. The pull request waits for the owner's approval on GitHub ([Changes that wait for the owner](owner-review.md)), Dependabot's too.

## Repo invariants

pstack carries these five rules into every plan, task, and review. They are the same words as in `AGENTS.md` and `REVIEW.md`.

<!-- invariants:start -->

1. **Layers.** A package imports only lower layers, through `@kv/<name>` or `@kv/<name>/native`, as `docs/architecture/layers.json` says. A lower module learns about a higher one only through a registry row or a `domain_events` row.
2. **`content.visible_to`.** Every read of posts goes through `content.posts_visible`, which applies `content.visible_to`. No screen, view, or module re-implements visibility.
3. **`moderation.admit`.** Every write RPC calls `moderation.admit` first, unless `kernel.invariant_exemptions` lists it with a reason.
4. **`domain_events`.** A state change that another module may care about writes a `domain_events` row through `kernel.emit` in the same transaction. Payloads carry IDs, never text content.
5. **Kouri-Vini rule.** Never write, complete, or invent Kouri-Vini or French text: not in catalogs, seed data, notification templates, store listings, or tests. Add the key in English only and leave `fr` and `lou` empty.

<!-- invariants:end -->

## Checks pstack runs before it reports done

- `npm run pr-ready`
- `npm run db:test` when `supabase/` changed

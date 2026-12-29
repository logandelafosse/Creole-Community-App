# REVIEW.md

How a change is reviewed, by a person or an agent.

## Invariants

<!-- invariants:start -->

1. **Layers.** A package imports only lower layers, through `@kv/<name>` or `@kv/<name>/native`, as `docs/architecture/layers.json` says. A lower module learns about a higher one only through a registry row or a `domain_events` row.
2. **`content.visible_to`.** Every read of posts goes through `content.posts_visible`, which applies `content.visible_to`. No screen, view, or module re-implements visibility.
3. **`moderation.admit`.** Every write RPC calls `moderation.admit` first, unless `kernel.invariant_exemptions` lists it with a reason.
4. **`domain_events`.** A state change that another module may care about writes a `domain_events` row through `kernel.emit` in the same transaction. Payloads carry IDs, never text content.
5. **Kouri-Vini rule.** Never write, complete, or invent Kouri-Vini or French text: not in catalogs, seed data, notification templates, store listings, or tests. Add the key in English only and leave `fr` and `lou` empty.

<!-- invariants:end -->

## Severity

- **Blocking**: must be fixed before merge. Any broken invariant, and every item in the list below.
- **Major**: a real defect or a missing test for new behavior. Fix before merge unless the PR says why not.
- **Minor**: clarity, naming, small duplication. Fix or leave a follow-up.
- **Nit**: taste. Never blocks.

These words are for the change under review. For a problem that is already on `main`, use P1 to P3 (`docs/agents/severity.md`). A change that would add a P1 or a P2 is Blocking. Tell only the session that started you about a security flaw in what is already merged, never the pull request.

## Always blocking

- Content visible that `content.visible_to` would exclude.
- A write that bypasses `moderation.admit`.
- A state change with no `domain_events` row.
- An upward, same-layer, or deep import.
- An invented Kouri-Vini or French string.
- A subject type or scope used but not registered.
- A secret in the bundle, in logs, or in error reports.
- Post text, message text, email addresses, or tokens in logs, events, or error reports.

## Always check

- RLS is on for every new table; new definer functions pin `search_path` and are not executable by `anon` or `public`.
- New `api` views are `security_invoker` and filter inactive actors.
- New write RPCs have pgTAP tests for the allowed path and each refused path (`npm run lint:db` fails on a `kv:` code no test names).
- A new api function members can call that changes state is a write RPC or listed under `write_listed` with a reason; a new api read that returns a person's name or picture is in `105_hidden_profiles.test.sql`.
- Every request a hook or screen makes says what happens when it finishes late, out of order, twice, after the screen closed, or after another account signed in, and has tests for those cases (`useRequestGate`, `docs/testing.md`).
- The diagrams in `docs/architecture.md` and `docs/deployment.md` still show what the code does. When a hash after `Compared:` changed, compare that diagram with the code yourself: a new hash on a diagram that no longer fits is a Major finding. So is a new path between the app, the database, a function or an outside service that no page describes.
- Screens call one module function and never import `@supabase/*`.
- Every control has a role and a label; touch targets are at least 44 points.
- No literal UI text outside the English catalog.
- UI follows `docs/design/README.md`: kit components and token classes only, no raw colours, fonts or radii, and the PR names the design part it follows.

## Proof

A claim in a PR is backed by a test, a command output, or a screenshot. The gate checks that each criterion has a proof; the reviewer checks that the proof shows it. "Works on my machine" is not proof. UI changes by agents show before and after screenshots, in light and dark, in the PR description, including changes to theme tokens, styles, icons and images (AGENTS.md, Design).

## Paths that need a person

The check `owner-review` asks the owner about these (`docs/agents/owner-review.md`). If a change belongs here and `npm run pr-gates` doesn't say so, that is a Major finding: the description needs a line `Owner review: <why>`.

`supabase/migrations/` (existing files), RLS policies, auth configuration, the files in `.agents/scripts/lib/protected.mjs` (workflows, the gates and guards, CI's check scripts, `kernel.invariant_exemptions`, `.agents/pstack.json`, `CODEOWNERS`), and the commands CI runs from a `package.json`.

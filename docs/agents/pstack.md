# pstack setup

pstack is the agent workflow for this repo. The repo rules outrank it: when pstack and `AGENTS.md` disagree, `AGENTS.md` wins and the conflict is reported in the PR.

The plugin is pinned to one version in `.claude/settings.json`. Upgrading it is a PR of its own that a person reviews.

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

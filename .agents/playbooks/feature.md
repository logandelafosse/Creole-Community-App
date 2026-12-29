---
extends: feature
when: A change adds or changes something a member, a moderator or another module can do.
---

# Feature, in this repo

Read "Using a playbook" in `docs/agents/pstack.md` first.

- **Before** "Trace the affected subsystem" write the acceptance criteria from the issue, each as something a test or a screenshot can show. If the issue has none, propose them in the brief before any code. They become the rows of the `## Acceptance` table.
- **After** "Trace the affected subsystem" name which of the five invariants (`AGENTS.md`) the change touches, and which layer it belongs to (`docs/architecture/layers.json`).
- **In** "for the shape" skip `architect` when the change follows a pattern the repo already has: a migration (`add-migration`), a module (`add-module`), a subject type (`add-subject-type`). Use that skill instead.
- **Replace** "Delegate code-writing to a subagent" with one `coding-specialist` per issue. It writes the tests from the acceptance criteria first and shows them failing once. No `arena` unless the coordinator asks for one. If the change would pass about 600 production lines, split the issue first.
- **In** "Verify on the matching surface" the surface is the `verify-app` skill for a screen or for what people can do. A `general` agent that didn't write the change uses the app as a member and tries to break it. For SQL alone it is pgTAP on a local database (`npm run db:test`).
- **Replace** "Rebase into small, ordered commits" with small commits on the branch. Merge `main` in, never rebase a pushed branch. A stacked branch moves with `npm run restack`.

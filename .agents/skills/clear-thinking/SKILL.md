---
name: clear-thinking
description: Use before starting any issue or when stuck. Restate the goal, list what is known and unknown, and pick the smallest next step.
---

# Clear thinking

1. Restate the issue's goal in one sentence, in the words of `CONTEXT.md`.
2. List the acceptance criteria. Each one becomes a test or a command output.
3. Name the module that owns the change and its layer (`docs/architecture/layers.json`). If the change needs a higher module, it goes through an event or a registry, never an import.
4. Check the five invariants in `AGENTS.md` against the plan. Write down which ones the change touches.
5. Mark what you do not know. A provider capability you have not checked is "[verify]": check it in the docs or leave it behind an adapter.
6. Pick the smallest step that moves one criterion to green, and do it.

## Before reporting done

Run `npm run pr-ready`. Every acceptance criterion has a test or an output to point to.

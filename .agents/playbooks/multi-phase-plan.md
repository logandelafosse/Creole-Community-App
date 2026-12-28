---
extends: multi-phase-plan
when: The work needs more than one pull request, or a new arc of the plan starts.
---

# A plan of several pull requests, in this repo

Read "Using a playbook" in `docs/agents/pstack.md` first.

- **In** "Write the plan file" keep the plan where the work is tracked, not in `docs/`. A plan or note meant for the owner goes to the owner, never into the repo.
- **In** "Then one section per PR" give each pull request its acceptance criteria with the proof for each, its size (under about 600 production lines), the migration numbers it takes, and whether it changes a file only the owner decides about (`.agents/scripts/lib/protected.mjs`).
- **In** "Tests alone are not sufficient verification" the live box is the `verify-app` skill. A performance box is needed only when the change touches a paged list, a query or start-up.
- **In** "waits for the operator's review before merge" the pull requests that wait are the ones `AGENTS.md` and `REVIEW.md` say need a person. The rest merge on the reviewer's pass and green checks.
- **After** "Hand back the plan path and stop" wait for the owner's go. Then merge in build order. Each pull request follows `.agents/playbooks/feature.md` or `.agents/playbooks/bug-fix.md`.

---
extends: bug-fix
when: Something merged doesn't do what it should, whoever found it (a member, a log, a review or a test).
---

# Bug fix, in this repo

Read "Using a playbook" in `docs/agents/pstack.md` first. A security flaw whose fix isn't out yet has its own playbook, `security-fix.md` in this folder. Nothing about it goes into this public repo.

- **Before** "Reproduce it yourself on the matching surface" read what the code should do: the issue, `docs/` and the tests beside it. If they say the behavior is intended, stop and report that. Then grade the bug (`docs/agents/severity.md`). A P3 is written down and not fixed, unless that page says otherwise. For a P1 or a P2, somebody other than the finder does the next step.
- **In** "Reproduce it yourself on the matching surface" the surface is a Jest test for the app, and `verify-app` when it shows on a screen, pgTAP or `npm run db:up` for the database, and a Deno test for a server function. Never reproduce on the live project, and only read on dev (`docs/agents/hosted-jobs.md`).
- **In** "Delegate implementation to a subagent" use one `coding-specialist` for one bug. A second bug found on the way gets its own pull request.
- **After** "Verify on the same surface" look for the same mistake elsewhere: the other functions, screens or modules that follow the same pattern. Fix them here only when it is the same cause and the same few lines.
- **In** "the failing repro lands before the fix" the new test fails on `main` and passes on the branch: `npm run fix-proof` runs it on both, and so does the check `fix-proof` on a pull request whose title starts with `fix`. That is a row of the table of proofs: the test's file, and what it says on `main`. Put both outputs under `## Verification`, and the grade with its two sentences in the first part of the description. If no cheap test can show the bug, add a line `No failing test: <why>` to the description.
- **Before** "Opening a PR" start the `reviewer` agent on the branch. Every pull request here gets one, whatever its size.

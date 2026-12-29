---
extends: babysit
when: A pull request is open and has to get to green, or someone asks how one stands.
---

# Following a pull request, in this repo

Read "Using a playbook" in `docs/agents/pstack.md` first.

- **Replace** "On GitHub, status comes from the watcher" with the pull request's own events: subscribe to its activity and end the turn (`AGENTS.md`, "Waiting on CI"). Where you can't subscribe, run one command that waits for every check. For one look, read `gh api repos/{owner}/{repo}/commits/<head>/check-runs`.
- **In** "Never rebase, retarget, or force-push" a conflict or an old base is yours to clear on your own pull request: merge `main` in, and give a new migration the next number. The rest of that step stands.
- **In** "Order: conflicts, threads, CI" clear a conflict as the step above says instead of stopping. A red check has one of these causes:
  - `reviewed`: no pass yet, or the code changed after it. Get a second review of the change since the last one, then put in the new line. Never copy a line that no reviewer reported. Editing the description starts the check again; starting an old run again reads the old description.
  - `pr-gates`: read its message. Most often the description is missing a part.
  - `owner-review` waiting: it is the owner's. Do nothing to it, except to end your own older page after a push (`docs/agents/owner-review.md`, step 6).
  - A test that passed on the same code before: start the failed jobs again once, and write down which test it was. If it fails again, it's yours.
- **In** "Triage review-bot comments skeptically" the comments come from CodeQL and Dependabot. A finding about security never goes into a public answer (`.agents/playbooks/security-fix.md`).
- **After** "Owner approval is a wait" carry on with `shipping.md` once every check is green.

---
extends: opening-a-pr
when: The work is done on its branch and its pull request is next.
---

# Opening a pull request, in this repo

Read "Using a playbook" in `docs/agents/pstack.md` first.

- **Replace** "Rebase into small, landable commits" with small commits on the branch. Merge `main` in, never rebase a pushed branch. A stacked branch moves with `npm run restack`.
- **Replace** "Run `/deslop` over the diff before commit" with `npm run pr-ready`.
- **Before** "Title:" get the `reviewer` agent's pass on the branch. Put it after `**Reviewer's verdict:**`, and the line `Reviewed change:` from its report under it. Without both, the check `reviewed` is red and the owner isn't asked. Then run `npm run pr-gates`. It says whether the change waits for the owner (`docs/agents/owner-review.md`).
- **Replace** "Body: a one-minute briefing under 40 lines" with one of the two forms, every part filled in: `.github/PULL_REQUEST_TEMPLATE/owner-review.md` when the change waits for the owner, `.github/pull_request_template.md` otherwise. In the shorter form, each row of the `## Acceptance` table is a criterion from the issue with a proof a reviewer can open or run again. Screenshots go under `## Verification` when members see a change (`AGENTS.md`, "Design").
- **After** "Opening a PR does not start a babysit" subscribe to its activity (`AGENTS.md`, "Waiting on CI"). Never press Approve for the owner. After a push or an edit while his page waits, end the old page's run (`docs/agents/owner-review.md`, step 6).

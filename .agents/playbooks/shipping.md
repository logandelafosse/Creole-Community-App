---
extends: shipping
when: A pull request is reviewed and green, and it's time to merge it.
---

# Merging, in this repo

Read "Using a playbook" in `docs/agents/pstack.md` first. Agents merge their own pull requests. The four kinds of change in `docs/agents/owner-review.md` and every audit fix also need the owner's press of Approve, and Dependabot's pull requests are his to merge.

- **Replace** "Resolve the forge, then verify each PR independently before it lands" with the `reviewer` agent's pass in the description, one reviewer for one pull request. Green checks alone are no pass.
- **Replace** "Re-check that the verdicts still describe the code" with a look at the check `reviewed` on the newest commit. It compares the pass with the code. A pass covers the change and not what `main` did meanwhile, so read what `main` gained in the files you touch.
- **Replace** "Land bottom-up, one PR at a time" with these steps, for one pull request after the other:
  1. Run `npm run pre-merge` on its branch. If `main` moved, merge it in, push, and wait for the checks again.
  2. Read the newest commit and its checks: every one is green, `reviewed` and `owner-review` too, and no run of `owner-review` is still going.
  3. Merge exactly that commit: `gh api -X PUT repos/{owner}/{repo}/pulls/<number>/merge -f merge_method=squash -f sha=<that commit>`. GitHub refuses it when someone pushed meanwhile. Never turn on auto-merge, and never use an administrator's bypass.
  4. Read the pull request back. It says merged, and `main` has the commit.
  5. Move a branch that was stacked on it with `npm run restack -- <parent-branch>`.
- **After** "Leave the stack alone while it lands" wait for `main`'s own checks on the merge. If one is red, stop merging and say so.

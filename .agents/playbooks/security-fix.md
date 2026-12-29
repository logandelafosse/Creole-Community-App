---
when: A security flaw in something merged, whose fix isn't out yet, whoever found it.
---

# Security fix, in this repo

This playbook is the repo's own, and pstack has no version of it. Anyone can read this repo, its pull requests and its CI logs, so a flaw stays out of all of them until its fix is out (`docs/agents/severity.md` says what "out" means).

Until step 6, push nothing. No branch, issue, pull request, comment or CI run may say what the flaw is, or that there is one. Tell every agent you start the same. Notes, handover notes, the patch and the proof go in the private folder that the session was given, never in the repo. Without a folder, they go in the private chat with Logan.

1. Grade it (`docs/agents/severity.md`). For a P1, tell Logan now, in the private chat, with what he can do today, such as turning the feature off. A P3 goes on his private list, and you stop, unless that page says to fix it.
2. Prove it on a local copy of the newest `main`: `npm run db:up`, a Jest test or a Deno test. Somebody other than the finder does it. Never try it on dev or live.
3. Fix it in the same local copy, on a local branch. The failing test comes first, then the smallest fix. Commit there, because the reviewer and the gates read commits, with everything worded as step 6 says. Look for the same mistake in the other functions, views and screens that follow the pattern. The same cause in the same few lines belongs in this fix, and anything else gets its own.
4. Run `npm run pr-ready`, `npm run db:test` when `supabase/` changed, and each check that `pr-ready` lists at its end. `npm run fix-proof` shows that the new test fails without the fix. Its output is private too, so never write it in the pull request, and don't start the title with `fix`, which would run it in public. Then the `reviewer` agent tries to get around the fix, in the same local copy. A `coding-specialist` fixes what it finds, never the `fixer`, because that one pushes.
5. Fill in `.github/PULL_REQUEST_TEMPLATE/owner-review.md` twice, and show Logan both in the private chat, with the grade and the patch.
   - The full one is for him: what is wrong, who could use it, what the reviewer tried, what is left.
   - The public one is for the pull request, worded as step 6 says. Its problem statement is the rule that should hold, and its verdict is only "pass", with the line `Reviewed change:` from the reviewer's report.
   - If the code itself gives the flaw away, say so. Then he can press Approve as soon as the checks are green.
   - Ask once for his yes to make it public and to put it on dev right after the merge, and wait for it. When live has the flaw too, ask about that job by name.
6. On his yes, merge in the newest `main`, run step 4's checks again and open the pull request at once.
   - Everything in it says what is now guaranteed, not how the flaw worked and not that there was one: "Only group members can read a group's posts". That covers the branch, commits, file names, test names, comments in the SQL and the code, screenshots, the title and the description. Push screenshots only now.
   - The description has a line `Owner review: <what the change is about>`, such as `Owner review: who can read a group's posts`, so that it waits for his press of Approve. A flaw from the daily audit uses this line too, never an `Audit finding:` line or a branch that starts with `claude/audit-`, because both say that it was one.
7. After the merge, run the dev job at once (`docs/agents/hosted-jobs.md`), and check on dev that the fix is there. Live only on his yes to that job.
8. Tell Logan where it stands: merged, on dev, on live, and what still runs the old version, such as an app that hasn't been updated. The flaw stays private until all of them have the fix.

If the flaw becomes public before the fix does, tell Logan at once. Finish step 4, and then step 5 is one short question.

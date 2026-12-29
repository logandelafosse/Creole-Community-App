---
when: main is red, or something that merged does harm and nobody knows the cause yet.
---

# Undo a merge

pstack has no playbook for this, so this one replaces nothing. Undoing comes first and the cause second: members and the other pull requests wait for a working `main`, and a cause found in a hurry is often the wrong one.

1. **See what broke.** Read the failing job of the newest CI run on `main`. If the same job passed on the same code before, or the run was stopped or ran out of time, start the failed jobs again once. `npm run pre-merge` stays shut until they're done. If they pass, `main` was fine: write down which test it was, and stop here.
2. **Find the merge.** It's the first red run after a green one. For harm without a red run, it's the merge that changed the part that misbehaves.
3. **Stop merging.** `npm run pre-merge` refuses every pull request while `main` is red. Tell the coordinator which merge it is, in one line.
4. **Choose.** Undo it, unless all three hold: you know the cause, the repair is a few lines, and a test shows it. Then repair it with a new pull request (`bug-fix.md`), and go on at step 7.
5. **Undo it.** `npm run undo -- <the pull request's number>`. It makes the branch `claude/undo-<number>` with the opposite change, from the newest `main`.
   - When later merges changed the same lines, it stops and names them. Undo the newest of them first, or repair `main` with a new change.
   - When the merge had a migration, the database part stays, because a merged migration may already be applied. Write a new migration that undoes it (`add-migration` skill), and change the database tests to match.
6. **Check it.** Run `npm run pr-ready`, and `npm run db:test` when `supabase/` changed.
7. **Open and merge it as any other** (`opening-a-pr.md`, `shipping.md`), title `revert: <the merge's title>`. It needs the reviewer's pass and green checks, and it takes back a change on the owner's list only with his Approve. Before merging, run `npm run pre-merge -- --repairs-main`: only this pull request may use that.
8. **Undo what is outside the repo.** The command lists it: the new migration where the old one was applied (the `migrate` job), then the server functions that were deployed (the `functions` job), and the app on phones. `docs/deployment.md`, "Roll back", says how for each part, and `docs/agents/hosted-jobs.md` who may do it.
9. **Watch `main`** until its own checks are green. Then tell the coordinator that merging goes on.
10. **Now find the cause** (`bug-fix.md`), and bring the change back in a new pull request with a test that would have caught it.

**A merge that exposed something, or let someone do what they shouldn't,** is a security flaw. Don't push the undo: its diff shows where the flaw is. Go by `security-fix.md` from its first step, with the undo as the fix. The owner says when it goes out.

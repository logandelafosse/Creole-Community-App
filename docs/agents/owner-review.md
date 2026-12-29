# Changes that wait for the owner

Most changes merge once the checks are green and a second agent has passed them. Four kinds also wait for Logan's press of **Approve** on GitHub, and so does every fix from the daily audit. He chose them on 2026-12-28, and that day he took out monitoring and the tools that only affect dev.

| Kind | What it covers |
| --- | --- |
| Who can see or do what | Access policies, table rights and roles, anything open to visitors, views that don't answer with the caller's own rights, the settings that say who may join or write, and the functions that answer "may this person see or do this?" |
| Sign-in and erasing accounts | Sign-in settings, the code that checks who calls a server function, account deletion and what each module erases |
| The merge rules | Workflows, gates and guards, CI's check scripts, the exemption list, existing migrations, the pstack version, the owner's form |
| Tools that touch live | Hosted jobs and every script and package they run on live, build profiles and which database a build uses |

These don't wait, though they look like it. The reviewer checks them as any other change:

- Sentry's dashboard, monitors and alerts (`tools/sentry/`). Their job gets Sentry's key and nothing else.
- The workflows `random-failures`, `smoke` and `local-stack`, as long as they only read the repo, open issues and use no secret but Sentry's address. A new job, another machine or another queue makes one wait again. A new workflow waits until he adds it to that list (`SMALL_WORKFLOWS` in `.agents/scripts/lib/protected.mjs`).
- `tools/local/`, the local stack.

What can reach both dev and live waits, monitoring too: a server function that anyone may call, a hosted job, the app's settings file. When it isn't clear, it waits.

`KINDS` in `.agents/scripts/lib/owner-review.mjs` has the exact patterns. They read file names, SQL statements and [the page of who can see and do what](../security/access-rules.md), which is written from the database: a change waits when a function there loses a check or a refusal, when more people can call it, when a new one that members can call checks nothing, and when a view, a table, a row rule or a trigger changes.

They can still miss a change that belongs on the list. The page names the checks in a function, and doesn't know whether they work. So it can't see:

- a check that never runs, or that is used the wrong way round
- a condition inside a query, such as `where account_id = me`
- what a function returns, such as one more column
- realtime publications, rows of settings, and whether an inner function runs with its owner's rights or the caller's

When you see one, as its author or its reviewer, add a line `Owner review: <why>` to the description, and it waits too.

## What an agent does

1. Run `npm run pr-gates`. It says whether the change waits, and why.
2. If it does, write the description from `.github/PULL_REQUEST_TEMPLATE/owner-review.md`. He reads that and not the diff, so leave out file and function names, and never leave "What's left" blank.
3. Get the reviewer's pass on the branch before the pull request opens, and put it after `**Reviewer's verdict:**`. While a part is empty, the check fails and he isn't asked.
4. The check `owner-review` then waits for him. Go on with other work.
5. New code asks him again. Merging `main` in, or a change to the description, doesn't, as long as the change itself is the same.
6. After a push or an edit while a page waited for him, look at the runs of your pull request, newest first:

   ```sh
   gh api "repos/logandelafosse/Creole-Community-App/actions/workflows/owner-review.yml/runs?per_page=30" \
     --jq '.workflow_runs[] | select(.display_title | startswith("#<number> ")) | [.id, .status, .created_at] | @tsv'
   ```

   When the newest is `pending` and an older one is `waiting`, GitHub holds the new page back until he answers the old one. End the older one. A normal cancel doesn't, because the job runs whatever happens before it.

   ```sh
   gh api -X POST repos/logandelafosse/Creole-Community-App/actions/runs/<the older run's ID>/force-cancel
   ```

   Only then, only the older run, and only on your own pull request. It answers nothing for him: the new run asks as soon as it starts. Give him the new link.

**Never press Approve or Reject, by any route, and never change the environment `owner-review`.** Agents use his GitHub account, so GitHub can't tell the two apart. That press is his alone, even when he said yes in a chat. If he declines, stop, and ask him what he wants instead.

A fix from the daily audit has a branch that starts with `claude/audit-` or a line `Audit finding: <its number on the private list>`. A security flaw uses the `Owner review:` line instead, worded so that nobody can tell (`.agents/playbooks/security-fix.md`).

## How it works

`.github/workflows/owner-review.yml` runs `main`'s copy on every pull request and reads the pull request as data.

1. `look` decides whether the change is on the list, whether the description is ready, and whether the environment is set up safely.
2. `owner-review` is the check to require. When the change waits, it runs in the environment `owner-review`, which holds it until he answers. Otherwise it passes at once.
3. `record` runs after his approval. Its name has a hash of the change, so a later run can see that he approved the same change before.

Before a merge, wait for any `owner-review` run that is still going: after a change to the description, the old result stays on the commit for the few seconds until the new run has looked.

## Settings, once, by the owner

1. **Settings**, **Environments**, **New environment**, named `owner-review`. Add yourself as the only required reviewer. Leave **Prevent self-review** off, turn off the option that lets administrators bypass the rules, and allow only the branch `main`.
2. **Settings**, **Actions**, **Policies**, a new active policy for the workflows `.github/workflows/pr-gates.yml` and `.github/workflows/owner-review.yml` that allows the event `pull_request_target`. GitHub blocks that event in public repositories unless a policy allows it. These two need it to run `main`'s copy, and they never run anything from the pull request.
3. **Settings**, **Rules**, the rule for `main`: add `owner-review` to the required checks.

With one account this is a rule and a record, not proof: an agent that ignored its rules could press the button as him.

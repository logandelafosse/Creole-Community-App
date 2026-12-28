# How serious is it: P1 to P3

For bugs and security flaws in what is already merged, whoever finds them: a member, the daily audit, a log, a review or a test. It says what is worth fixing. A problem in a change that isn't merged yet keeps the words in `REVIEW.md`.

## Grade it

Answer two questions. How hard it is to fix isn't one of them.

**How bad is it for the person it happens to?**

- **Serious:** any of these.
  - Somebody sees content or personal details that aren't meant for them, or uses rights they don't have.
  - An account is taken over, or something a member made is lost for good. A draft isn't, it's moderate.
  - Somebody who was blocked can still see or reach the member who blocked them, or a report can't be sent or acted on.
  - People can't get in, or an account can't be deleted.
- **Moderate:** a main task fails, or the app says something that isn't true. The main tasks are joining, reading, posting, groups, messaging, events, reporting and blocking. Getting past a check or a limit is moderate when it reaches other members, or when it guards sign-in, codes or money. Otherwise it's minor.
- **Minor:** annoying or untidy, or a part that isn't one of the main tasks.

Go one step down when the only harm is that something fails, and trying again or another way inside the app works. Closing the app, reinstalling it or changing words until it works doesn't count. Never go down for something that was seen, taken or lost.

When it hits the people who run the app and not a member, ask what members would lose if it went wrong.

**How easily does it happen?**

- **Easily:** in normal use, a weak connection included, or on purpose by any member or outsider without special access. Calling the server by hand counts as on purpose.
- **Rarely:** it needs unusual timing, somebody with a special role to do it, or several things to go wrong at once.

When it only happens to people in some state, such as being suspended, it's rare while fewer than one member in twenty is in it. A state that somebody can get into on purpose, to do harm, is easy.

If nobody can meet it yet, because the feature is off, it's a P3 for now. Write down what turns it on. That feature doesn't open until the problem is graded again, and the P3 is never closed for its age.

| | Happens easily | Happens rarely |
| --- | --- | --- |
| **Serious** | P1 | P2 |
| **Moderate** | P2 | P3 |
| **Minor** | P3 | P3 |

**Between two grades:** take the higher one for a security flaw and the lower one for a bug. It's a security flaw when somebody could use it to see, change or stop what isn't theirs. Grade for the people who use the app today. Logan's grade always wins.

## What happens then

| Grade | What we do |
| --- | --- |
| **P1** | Tell Logan at once. Fix it today, before anything else. No invites and no release until it's fixed |
| **P2** | Fix it this week, worst first |
| **P3** | Write it down and don't fix it |

A P3 is fixed only if Logan asks, three different members report it, or somebody already changes that code and it takes a few lines. After 60 days without a new report, close it as not worth fixing, except for one whose feature is off.

Before the launch, grade the open list again: more people make rare things common.

## Rules

- A change that adds a P1 or a P2 doesn't merge.
- A P1 or a P2 needs proof before anybody fixes it: a test or a run on the newest `main` that shows it. Somebody other than the finder makes that proof.
- A security flaw stays private until its fix is out, which means on `main`, on every hosted project that had the flaw, and, when the fix is in the app, in the versions people use. No branch, issue, pull request or commit message says that it exists. Follow `.agents/playbooks/security-fix.md`.
- Write the grade with one sentence for each question, such as "P2: moderate, because the event isn't saved. Easily, because it happens on any weak connection." For a security flaw it goes on Logan's private list, and never in the pull request.

## Examples

All of these were fixed in December 2026.

| Grade | Problem | Why |
| --- | --- | --- |
| P1 | A private group could be set so that anyone could join it | Serious, easily |
| P1 | A member who blocked a moderator hid their posts from them | Serious, because a report about them couldn't be acted on. Easily |
| P2 | A weak connection could post something twice | Moderate, easily |
| P2 | Events skipped the review that posts go through | Moderate, because it reaches other members. Easily |
| P3 | An evening event couldn't end after midnight | Minor: the end can be left out |
| P3 | The feed reader's small faults | Minor |

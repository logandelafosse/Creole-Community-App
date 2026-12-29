# Reports and moderation

Members report what breaks the rules. Moderators read each case, decide it with a note, and answer claims on pages.

## What people can do

- Report a post, a comment, a profile or a message that isn't theirs, with a reason and an optional note.
- Mute or block the person right after reporting a profile.
- Read the community rules again from Settings.
- As a moderator or an admin, read the queue. The oldest case comes first, and a case over 24 hours is marked.
- Hide, restore, warn, suspend for 1, 3, 7 or 30 days, dismiss, or reopen a closed case.
- Publish or hide what the word filter or a recent warning held.
- Approve or reject a claim on a page, with an optional note to the person who sent it.

## What has to stay true

- The reported member never learns who reported them. A group's organizers see the report without the reporter.
- Reports on the same thing join one open case. The same member counts once in it.
- The case keeps what was reported as it was at the first report, even if the author deletes it.
- Every decision on a case needs a note, and goes in a record that nobody can edit.
- Nobody sees or decides a case about themselves or a page they manage. Nobody warns or suspends an admin.
- A hidden post or comment is gone for everyone, its author too. A hidden profile still shows to its owner, and a hidden message to its sender. Restoring brings each one back.
- The author of a hidden post or comment, and a warned member, get a notice. It doesn't say who decided, and it can't be turned off.
- Dismiss isn't offered for held content. Its case stays open until it is published or hidden, even after a warning.
- A moderator sees a private message only when somebody reported it, with up to five messages before it.
- A suspended member can't read or write, and others don't see them. It ends by itself. For 30 days, new posts and comments wait for a check.
- Approving a claim rejects the other claims on that page. The proof is for moderators only.

## Drive it

1. `ann` writes a post. `ben` opens it, then `ben tap "#feed-item-more"`, `ben tap "#post-menu-report"`, `ben tap "#report-reason-harassment"` and `ben tap "#report-send"`. The screen says "Thanks for telling us".
2. `mo open /settings`, `mo tap "Review reports"`, then `mo tap "#queue-row"`. The case shows the text, the reason, the note and past actions.
3. `mo tap "radio:Hide"`, `mo fill "Note for the record (required)" "Rude"`, `mo tap "Apply: Hide"`. The queue is back without the case. For Ben, the post says "This post isn't available".
4. `npm run member -- deliver`, then `ann open /notifications`. "Your post was hidden" is there, and tapping it opens the rules.
5. Suspend: report a profile with `#profile-more` and "Report". Mo picks "radio:Suspend" and "radio:3 days". The member's posts leave Ben's Home.
6. A message: `ben tap "Report message from Ann Member@1"` in their conversation. Mo's case shows the reported message and the earlier ones.
7. A claim: Ben opens an unclaimed page from `/directory`, taps "Claim this page", fills "How you are connected to this page" and taps "Send claim". Mo opens "Page claims" and taps `#claim-approve`. Ben gets a notice.
8. Not for members: `ben open /moderation/queue` says "Only moderators and admins can open this screen."

## Gotchas

- Notices go out with a timed job. Run `deliver` before you look for one.
- A closed case isn't in the queue. To restore or reopen, open `/moderation/case/<id>`. `sql "select case_id, subject_type, state from moderation.cases"` shows the IDs.
- Warnings and suspensions change what a person can do for 30 days. Use a new person for them, not `ann` or `ben`.
- A group's organizers have their own queue and fewer actions. See [Groups](groups.md).

# Moderation duty

Owner: Logan, and every moderator he names. Goal: every report resolved within 24 hours (the `moderation_cases` check warns at 12 hours and fails at 24).

## Each day

1. Open Moderation, Queue in the app. Cases are oldest first, with how long each has waited and the reasons given. Only moderators and admins see it; group organizers see their own group's queue.
2. Open each case. It shows the evidence (the subject as it stood at the first report, even if the author deleted it since), the reports and the subject's past actions. Reporters are never shown to the member the case is about.
3. Act with one of: hide, restore, warn, suspend (needs an end date), dismiss. A note is required; it is the moderator's record. Acting closes the case. The case of a held post, comment or event closes only when it is published (Publish, a restore in the log) or hidden: Dismiss isn't offered, and after a warning or a suspension the case stays open. A warning tells the member, and a hide tells the author of the post or comment, without the note or your name. Every action goes to the log (Admin, Log; `api.list_actions`).
4. Page claims: Settings, Page claims (`api.list_claims`, `api.decide_claim`). Approve only with proof that the person runs the organization.
5. Accounts waiting for approval (only in the `approval` sign-up mode): Admin, "Waiting for approval" (`api.list_pending_accounts`, `api.approve_account`).

## What lands in the queue

- Member reports (`api.report`).
- Held posts, comments and events: by the word filter (`held_term`), or because the author had a recent warning or suspension (`held_for_review`). Each opens a case with the text as evidence. If the author edits it meanwhile, the new text is added; the case shows the last one, because that is what Publish puts up. If the text changed after you opened the case, Publish is refused and the case offers the latest text.
- Content flagged by screening, once screening is on.
- Once screening is on, a pass publishes what was held for a recent warning and closes its case. A word-filter hold always waits for a moderator.

## Rules of thumb

- Nobody acts on a case about themselves or about a page they manage; it isn't in their queue. Another moderator or admin decides it.
- Admins are never warned or suspended, and only another admin can hide an admin's profile.
- Hide first when unsure; hidden content can be restored ([restoring hidden content](restore-hidden-content.md)).
- A wave about one member: suspend from one case, then resolve the others.
- More cases than one person can handle in a day: name another moderator (Admin screen, "Moderators and admins").
- An admin can take back a suspension or an approved page claim: Admin, Action log, the button on its row while it still holds (`api.undo_action`). It needs a note and is logged. The member's new posts are still checked first for 30 days after the suspension was given (`moderation.low_tier_days`). A page left without a manager can be claimed again.

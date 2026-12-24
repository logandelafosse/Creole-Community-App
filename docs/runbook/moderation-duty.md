# Moderation duty

Owner: Logan, and every moderator he names. Goal: every report resolved within 24 hours (the `moderation_cases` check warns at 12 hours and fails at 24).

## Each day

1. Open Moderation, Queue in the app. Cases are oldest first, with how long each has waited and the reasons given. Only moderators and admins see it; group organizers see their own group's queue.
2. Open each case. It shows the evidence (the subject as it stood at the first report, even if the author deleted it since), the reports and the subject's past actions. Reporters are never shown to the member the case is about.
3. Act with one of: hide, restore, warn, suspend (needs an end date), dismiss. A note is required; it is the moderator's record. Acting closes the case. A held post or comment is published only by restore; the other actions leave it held. Every action goes to the log (Admin, Log; `api.list_actions`).
4. Page claims: Moderation, Claims (`api.list_claims`, `api.decide_claim`). Approve only with proof that the person runs the organization.
5. Accounts waiting for approval (only in the `approval` sign-up mode): Admin, "Waiting for approval" (`api.list_pending_accounts`, `api.approve_account`).

## What lands in the queue

- Member reports (`api.report`).
- Posts, comments and events held by the word filter (`held_term`): each opens a case, with the text as evidence, and always waits for a moderator. If the author edits it meanwhile, the new text is added; read the last one, because that is what restore publishes. A restore is refused (`conflict`) when the author has changed it since the case was opened on screen: open the case again and read it.
- Content flagged by screening, once screening is on.
- Not in the queue: a post or comment held only because its author had a recent warning or suspension (`held_for_review`). It waits for screening, so while the `KV_SCREENING_API_KEY` secret is unset nobody is told of it. Publish one from the SQL editor as [restoring hidden content](restore-hidden-content.md) shows.

## Rules of thumb

- Nobody acts on a case about themselves; admins are never warned or suspended.
- Hide first when unsure; hidden content can be restored ([restoring hidden content](restore-hidden-content.md)).
- A wave about one member: suspend from one case, then resolve the others.
- More cases than one person can handle in a day: name another moderator (Admin screen, "Moderators and admins").

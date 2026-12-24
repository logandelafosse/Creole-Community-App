# Restoring hidden content

Owner: Logan.

Content is hidden by a moderator's `hide`, by a group organizer in their group, or by a screening flag. Hiding goes through `moderation.hidden_subjects` and each type's `set_hidden_fn`, and sends `content.hidden` to the author. Restoring reverses it and sends `content.restored`.

## In the app (preferred)

1. Open the case: Moderation, Queue, or the case from the log (Admin, Log). A closed case still takes a restore.
2. Choose Restore and write a note saying why. The restore is logged with your account.

Only global authority restores what a global moderator (or screening) hid; a group organizer restores only what was hidden in their group.

## From the SQL editor (when the app cannot be used)

1. Find the item: `select subject_type, subject_id, hidden_at from moderation.hidden_subjects order by hidden_at desc limit 20;`
2. Restore it as your own account, so the log names you: `select moderation.act('<your account id>', '{"subject_type": "post", "subject_id": "<id>"}', 'restore', '<why>');` (types: `post`, `comment`, `message`, `profile`).
3. Check: the row is gone from `moderation.hidden_subjects`, and `select * from moderation.actions order by action_id desc limit 1;` shows the restore.

## Held content

Restore also publishes a post or comment that was held, by the word filter (`held_term`) or for its author's recent warning (`held_for_review`), and sends its publish event again. Nothing else publishes held content but a screening pass. To list what is held: `select post_id, hold_reason, created_at from content.posts where state = 'held' order by created_at;` (and `content.comments`, by `comment_id`).

## What cannot be restored

- Content its author deleted (`state = 'deleted'`): the author must post it again.
- Content of an account that was purged after deletion.

# Delete your Nouzòt account

> **DRAFT for lawyer review (K108). Not yet published.**
> App stores ask for a public page like this one. Its address will be listed in the store forms (K109).

## In the app

1. Open **Settings**.
2. Choose **Delete account**.
3. Read the screen and confirm.

You are signed out on every phone. If you change your mind, sign in again within **14 days** and choose **cancel**.

## Without the app

Use this if you cannot open the app or you no longer have it.

1. Write to [TODO(owner): support email address].
2. Send the message from the email address you use to sign in to Nouzòt. If you sign in with Google or Apple, say which one.
3. Write "Delete my account" and your display name.

We may ask one question to check it is you. [TODO(owner): how requests by email are handled by hand, and the answer time. The app has no public web form.]

## What happens next

| When | What happens |
| --- | --- |
| At once | Your profile, posts, comments and messages are hidden from other members. You are signed out. Notifications to your phone stop. Post photos stop opening for others too (a link someone already opened can work for up to 15 more minutes), except for the people who can open a moderation case that names the photo: moderators and admins, and a group's organizers for a case in their group. They can still open it until your account is erased. **Your profile photo and group photos are not hidden:** anyone with their web address can still open them until the erasure. |
| Days 1 to 14 | You can sign in and cancel. Everything comes back, except other signed-in phones and phone notifications, which you turn on again. |
| After 14 days | A job runs every day at 09:00 UTC and erases your account. It handles at most 100 accounts a day. If you signed in with Apple and Apple does not answer, it can wait up to 3 more days. The last remaining admin is never erased. |

## What is erased

Your profile and photos, posts, comments, reactions, messages you sent, events you created, group memberships, follows, blocks and mutes, notifications, notification tokens, and your sign-in record and sign-in audit rows. Comments other people wrote on your posts go with your posts. If you signed in with Apple, we first ask Apple to cut the link to your Apple account.

## What is kept for a while

- If you were reported, a copy of the reported item (evidence) is kept for **[365 days]** after your account is erased. Your account identifier is not removed from it. Your former member identifier stays, and no longer points to anyone. **The copy is not anonymous:** it still holds your display name, bio, place, languages and post text as they were. [TODO(owner): K95. Confirm this period and wording.]
- The moderation log is kept without any account identifier. [TODO(owner): K95. Confirm.]
- Backup copies of your photos are deleted about 15 days after your account is erased.
- [TODO(owner): database backups. Say how long copies may stay in them.]

More detail: [privacy policy](privacy-policy.md), section 7.

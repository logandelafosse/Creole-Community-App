# Settings and leaving

One screen holds every choice a member has: profile, language, colours, messages, blocked and muted people, and notifications. It is also where they sign out or delete their account.

## What people can do

- Change the app's language, and choose light, dark or the phone's own mode.
- Choose who can message them: everyone, people they follow, or nobody.
- See whom they block and mute, and undo it.
- Turn each kind of notification on or off.
- Read the community rules, and send feedback.
- Sign out on this phone.
- Delete their account, and cancel that within 14 days.

Moderators and admins also find their own screens here.

## What has to stay true

- A change works at once and is still there after a reload. When it can't be saved, the old choice comes back and the screen says why.
- Language, messages and notifications belong to the account, and follow it to another phone. Light or dark belongs to the phone.
- With another language, a text that nobody has checked yet stays in English, with a mark.
- Warnings, and notices that a post or comment was hidden, can't be turned off. The screen says so.
- With Nobody, the member can't write messages either.
- Signing out ends the session on this phone only. Nothing of the account stays on the screen.
- A deletion hides the profile, posts, comments and messages from everyone at once, and signs out every phone.
- For 14 days, signing in shows only the date, Cancel the deletion and Sign out. Cancelling brings everything back.
- After that, the account is erased for good. [Account deletion](../../../../docs/data-and-security.md#account-deletion) says what remains.
- The last admin can't delete their account.

## Drive it

1. `cora open /settings`, `cora tap "radio:Dark"`, `cora tap "radio:Nobody"`, `cora tap "switch:New followers"`. After `cora reload`, all three are as she left them. Put them back.
2. `cora tap "radio:French"`: the texts stay in English and end with a star. `cora tap "radio:English@1"` goes back.
3. With somebody blocked or muted, their name is on the screen. `cora tap "Unblock One Tester"` or `cora tap "Unmute One Tester"` takes it off the list.
4. `one-1 open /settings`, `one-1 offline`, then `one-1 tap "radio:Nobody"`: the choice goes back, with a message. `one-1 online`.
5. `one-2 tap "#sign-out"` asks first. `one-2 tap "#sign-out-confirm"` ends at Sign in, and `one-2 open /home` stays there.
6. Deleting: `one-2 open /settings`, `one-2 tap "#settings-delete-account"`. The screen says what happens and when. `one-2 tap "#delete-account-confirm"` ends at Sign in, and One Tester can't open the profile any more.
7. Sign in as `one-2` again ([Signing up and in](sign-up.md)). The screen shows the date. `one-2 tap "#deletion-cancel"` opens Home, and the profile is back for the others.

## Gotchas

- Use a new person for deleting, not one of the five that everybody shares.
- Deleting prints a refused `auth/logout`. The server had already ended the session, so that line is expected.
- The dark setting wins over the `dark` and `light` commands. They work only with Match my phone.
- After five deletions in a day, the next cancel has to wait.

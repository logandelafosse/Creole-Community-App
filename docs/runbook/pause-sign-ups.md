# Pausing sign-ups

Owner: Logan. Pause sign-ups during a spam wave, an incident, or when moderation cannot keep up. Members already in are not affected.

There is no "closed" mode. The sign-up mode (`identity.signup_mode`) is `invite_only`, `approval` or `open`, and applies to the next person who signs up.

## Pause

1. In the app: Admin, "Who can sign up", choose "An admin approves each account" (`approval`). Every new account then waits at `pending_approval` until an admin approves it (Admin, "Waiting for approval"). This is `api.set_signup_mode('approval')`; it records `signup_mode.changed`.
2. To also stop invite codes from letting people through in `invite_only` mode later, cancel them in the app (Admin, "Invite codes", "Cancel code"; it records `invite_codes.cancelled`). For many at once, expire the open ones from the SQL editor: `update identity.invite_codes set expires_at = now() where expires_at is null or expires_at > now();`

Accounts left waiting are removed by the daily cleanup once declined (Admin, "Waiting for approval", Decline).

## Resume

1. Admin, "Who can sign up": back to "Invite code needed" or "Anyone can join" ("Anyone can join" asks you to confirm).
2. Make new invite codes if needed (Admin, "Invite codes").
3. Approve or decline everyone who waited.

Do not switch off sign-in methods (`identity.sign_in_methods`) to pause sign-ups: that also locks out members who sign in with that method.

# Feedback

Members, and people who can't sign in yet, tell the app team about a problem or an idea. What they send is public, so they see all of it, and that everyone can read it, before it goes.

## What people can do

- Open Send feedback in Settings, or "Trouble signing in? Tell the team" on the sign-in screen, or "Need help? Tell the team" while signing up.
- Send a problem, with the part of the app it is about, or an idea.
- As a member, add up to three screenshots, and cover, crop or remove each one.
- Check what they wrote and what the app adds, then send, edit or go back.
- Let the team email them. This is off at first. Somebody without an account can leave an address instead.
- Keep feedback for later, and send, edit or delete it under Your feedback.

## What has to stay true

- Nothing goes out until the person presses Send publicly, or Try again. The app may ask about saved feedback, but never sends it by itself.
- The check screen lists everything that the app adds. For an idea, that is only the app version.
- Before the press, the screen says that everyone can read it. Nothing the app adds says who sent it: no name, email, member code, phone model or language.
- A text that seems to identify someone (an email, a phone number, a profile, a code, their own name, another member's full name) isn't sent. The screen asks them to take it out and doesn't say what it found.
- What they wrote is never lost when a send fails. It waits on this phone, and only for the account that wrote it.
- Sending the same item again after a lost answer makes one item for the team, not two.
- Once sent, the phone keeps only the reference, not the text or the screenshots.
- Signing out takes the account's list off the phone.
- A member can send five a day. After that, both kinds are off until tomorrow, and saved feedback stays.
- Content and people go to Report, and the first screen says so.

## Drive it

1. `ann open /settings`, `ann tap "#feedback-settings-send"`, `ann tap "#feedback-kind-problem"`, `ann fill "#feedback-text" "The photo stays grey"`.
2. `ann photo "Add a screenshot"`. It shows on the form, with a line about covering private details.
3. `ann tap "#feedback-check"`. "Check before you send" shows the text, the screenshot, the app version and the browser, under "Everyone can read this".
4. `ann tap "#feedback-send"`. There is no GitHub token here, so the server answers `not_configured`. The screen says "It didn't go through", with "Try again" and "Save for later".
5. `ann tap "Save for later"`, then `ann open /feedback/history`. It is under "Waiting to send". "Edit" brings back the text. `ann tap "Delete"`, then `ann tap "Delete@2"` takes it off the phone.
6. Offline: write an idea and check it, then `ann offline` and `ann tap "#feedback-send"`. It says "You're offline". After "Save for later", `ann online` and `ann open /home`, the app asks nothing: it asks "Send your saved feedback?" only after a sign-in. The idea is under Your feedback in Settings.
7. Signed out: a new person taps "Trouble signing in? Tell the team". There is no screenshot, but a box for a reply address. After "Save for later", the sign-in screen says "Send the feedback you saved".

## Gotchas

- Sending can't work on this machine, so you can't reach the thank-you screen, the reference or the daily limit. The tests in `packages/feedback/src` cover them.
- A send that is refused this way doesn't count for the day.
- `feedback/review` and `feedback/screenshot` need an item in hand. A reload there goes back to the first screen.
- Covering and cropping need a drag, which the commands don't have. Try them by hand.
- After a sign-in with feedback waiting, the app asks about it, and that question covers the screen. Tap "Not now" first. Signing out in Settings takes the feedback off the phone, so the question comes only after a session that ended another way.

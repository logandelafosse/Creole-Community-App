# Signing up and in

Somebody new picks a language, signs in without a password, and goes through a few steps before the app opens. Someone who comes back signs in and lands where they were going.

## What people can do

- Choose the app's language on the first screen, before anything else.
- Sign in with a code sent by email. Google and Apple show only when they are turned on.
- Say the month and year they were born. A person has to be 18 or older.
- Enter an invite code, or wait for an admin's approval. The sign-up mode decides which, or neither.
- Read and accept the community rules.
- Set up a profile, or skip it.
- Follow suggested pages and join suggested groups, or skip them.
- Sign out or ask the team for help at each step after sign-in.

## What has to stay true

- Nobody gets past a step by opening a link. The app shows the step that is due, and the server refuses the rest.
- After sign-in, the app opens the link that brought the person there.
- The age check happens once. The app says so first. Only the result is kept, never the month or year.
- Someone under 18 is signed out and can't try again with that account. The screen doesn't say which age is needed.
- A wrong code at any step says what is wrong and lets the person try again. Guessing invite codes is limited to ten tries an hour.
- Closing the app to read the mail loses nothing. It opens on the code step again.
- A new version of the rules has to be accepted before taking part again.
- An account that is new or signed out sees nothing that members wrote, not even a name.

## Drive it

Use a new name, here `one-1`. The steps after sign-in show once for each account.

1. `one-1 open /`, then `one-1 look` until it says Language. `one-1 tap Continue`.
2. `one-1 tap "Continue with email"`, `one-1 fill "#email-address" one-1@example.com`, `one-1 tap "Send code"`. The screen names the address.
3. `npm run member -- code one-1@example.com` prints the code. `one-1 fill "#email-code" <code>` and `one-1 tap Continue`. The screen asks for a birth date.
4. `one-1 open /home` comes back to the same step.
5. `one-1 fill "#age-month" March`, `one-1 fill "#age-year" 1990`, `one-1 tap Continue`. For somebody else, a year under 18 ends at "Thanks for your interest", also after signing in again.
6. `one-1 fill "#invite-code" WRONG` and `one-1 tap Continue`: no invite matches. Then the same with `LOCAL-INVITE`.
7. `one-1 tap "I agree"`. `one-1 fill "#profile-name" "One Tester"`, `one-1 photo "Add a photo"`, `one-1 tap "#profile-save"`.
8. `one-1 tap "Join Music"`: the button says Joined, and Skip for now turns into Continue. `one-1 tap "#suggestions-finish"` opens Home.

## Gotchas

- A new code for the same address can be asked for after 60 seconds. A code works for an hour.
- Capitals, spaces and dashes in an invite code don't matter.
- A person who skips the profile has no name. Others see "No name", and lists and buttons use it too.
- The sign-up mode is one setting for everyone. Put it back after trying another one.

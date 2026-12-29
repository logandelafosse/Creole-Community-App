# Admin

Admins decide who can join, name moderators and other admins, set the word filter and the community rules, and read the record of every decision.

## What people can do

- Choose who can sign up: with an invite code, after an admin's approval, or anyone.
- Make invite codes with a number of uses and an end date, share them, see who used each one, and cancel one.
- Approve or decline accounts that wait for approval.
- Find a member by name, and give or take away the moderator or admin role.
- Read the action log, and filter it by place, by who acted and by member.
- End a suspension early, or remove the manager of a page whose claim was approved.
- Add a term to the block list or the hold list, move it to the other list, or remove it.
- Publish a new version of the community rules.

## What has to stay true

- Only admins get in. Moderators don't, and the server refuses them too.
- The last admin can't give up the role.
- A new code shows only once. The list never shows it again, only its number, uses and dates. The screen asks before it takes away codes that weren't shared.
- Cancelling a code stops new people. Those who joined with it stay.
- An admin sees an email address only while that person waits for approval.
- A new sign-up mode counts for the next person who signs up. Letting anyone join asks first.
- Every role change, word filter change, new version of the rules and undo is in the log, with who did it. Nobody can edit the log.
- An undo needs a note, happens once, and says so when it was already over.
- A blocked term refuses a post, comment or message. A held term keeps a post or comment out of sight until a moderator decides. A message it holds stays with its sender and opens no case. A change counts from the next one written.
- After a new version of the rules, everyone has to accept it before they go on: the app opens the rules, and nothing loads until they agree.

## Drive it

1. `ada open /settings`, `ada tap "Admin"`. The screen starts with "Who can sign up". For Mo, `mo open /admin` says "Only admins can open this screen."
2. Codes: `ada fill "Uses per code" 2`, `ada tap "Make codes"`. "New codes" shows the code once. `ada tap "Cancel code 2"` (the number in the list), then "Yes, cancel it": the row says "Cancelled" and the date.
3. `ada tap "Who used code 1"` lists the people who joined with it.
4. Roles: `ada fill "Find a member by name" "Ben"`, `ada tap "Search"`, `ada tap "Make Ben Member a moderator"`, then "Yes, make moderator". Ben's Settings now has "Review reports". Take it back with "Remove Ben Member as moderator" and "Yes, remove".
5. Last admin: `ada tap "Remove Ada Admin as admin"`, "Yes, remove". It is refused with "You're the last admin."
6. Word filter: `ada open /admin/word-filter`, `ada fill "New term" "zanzibird"`, `ada tap "Add to the hold list"`. A new post with that word tells its author that a moderator will look at it, and Mo's queue says "Caught by a check". Then "Remove zanzibird" and "Yes, remove".
7. Log: `ada open /admin/log`. All of it is there, newest first. For a suspended member, `ada tap "End the suspension of <name>"`, `ada fill "#undo-note" "Checked"`, `ada tap "#undo-confirm"`. It says "The suspension has ended."
8. Rules: `ada open /admin/rules` shows the current version. The publish button stays off until the text changes, and then it asks first.

## Gotchas

- The sign-up mode and the word filter count for everyone on this server. Put them back when you're done.
- A published version of the rules can't be taken back, and everyone here then has to accept it.
- The people waiting for approval show only when the mode is, or was, "An admin approves each account".

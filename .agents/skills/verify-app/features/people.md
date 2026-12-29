# People and pages

Each member has a profile. A page is the profile of an organization, a business or a news source. People follow both, and can mute, block or report them.

## What people can do

- Open a profile from a post, a comment, a member list or a follow list. It shows the person, their posts, their groups and who they follow.
- Follow and unfollow, and open the lists of followers and following.
- Write to a member with Message.
- Mute, block or report from More.
- Edit their own name, photo, text, place, languages, level and professions (up to three, from a list).
- Find members by profession, name or place, and keep only those who speak Kouri-Vini, in Find people (from Community).
- Find organizations in the directory, by name or type.
- Claim a page that has no manager, with a text and up to four photos as proof.
- As a page's manager, edit the page and post as it.

## What has to stay true

- A block works both ways. Neither sees the other's profile, posts or comments, and neither can write to the other. The follows between them end, and unblocking doesn't bring them back.
- A mute works one way. Only the person who muted stops seeing posts and comments. The profile still opens, so they can unmute there. The page behind News can't be muted.
- Find people lists only members who chose a profession. Somebody blocked (either way), muted, hidden, suspended or leaving isn't in it.
- Nobody is told that they were muted, blocked or reported.
- Staff and a group's organizers keep seeing somebody who blocks them, where they work. [Who can see what](../../../../docs/data-and-security.md#who-can-see-what) has the details.
- A profile that is hidden, suspended or about to be deleted is not available, and gives no name, photo or list.
- Follow counts match the lists that the same reader can open.
- A profile lists a private group only for people who are in it too.
- Only a page's managers edit it and post as it. Nobody messages or reports themselves or a page they manage, and the app offers no Follow there.
- Only moderators and the sender read a claim. A page with a manager can't be claimed. The answer to a claim comes as a notice, without the moderator's name.

## Drive it

1. `one-1 open /home`, then tap the name on a post: `one-1 tap "Open Ann Member's profile"`. For somebody with no post, open `/actor/<id>`.
2. `one-1 tap "#follow-button"`: it says Following, and the number goes up. `one-1 tap "#follow-counts-followers"` lists One Tester.
3. Mute: `cora tap "#profile-more"` on One Tester's profile, `cora tap "#actor-menu-mute"`, `cora tap "#actor-menu-mute-confirm"`. Their posts leave Cora's Home. The menu now says Unmute.
4. Block: the same with `#actor-menu-block` and `#actor-menu-block-confirm`. The profile turns into "This profile isn't available", for both. `cora tap "#profile-unblock"` or Unblock in Settings undoes it.
5. `one-2 open /edit-profile`, `one-2 fill "#profile-name" "Two Tester"`, `one-2 tap "#profile-save"`: "Your profile is saved." An empty name is refused.
6. Claim: `one-1 open /directory`, `one-1 fill "#directory-search" nouz`, tap the page, `one-1 tap "#page-claim"`. `one-1 fill "#claim-proof" "I run this page"`, `one-1 photo "#claim-add-photo"`, `one-1 tap "#claim-send"`. After a moment the claim is waiting for a moderator, and the form is gone.

7. Professions: `one-2 open /edit-profile`, `one-2 tap "#profile-add-profession"`, `one-2 tap "#profession-plumber"`, `one-2 tap "#profession-close"`, `one-2 tap "#profile-save"`. Then `one-1 open /people` lists them, and `one-1 tap "#people-profession"`, `one-1 tap "#profession-nurse"` leaves them out.

## Gotchas

- Find people has only members with a profession. For anyone's ID: `sql "select actor_id, display_name from actors.member_profiles"`.
- Follows, claims and profile changes have limits. A new account can send three claims a day.
- Claim this page shows only while nobody manages the page, so an approved claim takes it away for everyone.

# Groups

People join groups and post in them. The person who starts a group owns it, and can name organizers to help run it.

## What people can do

- Browse and search all groups in Community, private ones too.
- Join an open group at once. Ask to join one that approves its members, and take the request back.
- Read and write posts in a group, see who is in it, and leave it.
- Start a group, once they have used the app on 30 days. It is public or private, and open or by approval.
- Give the group a photo of their own when they start it.
- As an organizer, change or remove the group's photo, answer requests, remove members, and hide or restore reported posts and comments in that group.
- As the owner, also make somebody an organizer, or stop it.

## What has to stay true

- Only its members see a private group's posts and members, on every screen. Others see its name, description, photo and number of members.
- A private group is always joined by asking.
- Joining a group is following it. Its posts are in Following for as long as the person is a member.
- Somebody who was removed can come back only when an organizer says yes, even to an open group. Somebody who left can join as before.
- One request is waiting per person and group. The organizers are told about it, and the person is told the answer.
- Only the group's organizers and its owner change its photo. The old one is gone from every screen at the next read.
- An organizer has no power outside the group, and can't remove another organizer. Nobody can remove the owner, and the owner can't leave.
- An organizer never sees who sent a report. Nobody decides on a report about themselves.
- Creating again after a lost answer makes one group, not two.

## Drive it

1. Let Cora start groups by giving her 30 days: `sql "insert into identity.active_days select account_id, current_date - n from actors.actors join actors.member_profiles using (actor_id), generate_series(1, 30) n where display_name = 'Cora Organizer' on conflict do nothing"`.
2. `cora open /community`, `cora tap "#groups-start"`, `cora fill "#group-new-name" "One quiet corner"`, `cora tap Private`, `cora tap "#group-new-create"`. The group opens, with Cora as owner.
3. `one-1 open /community`, `one-1 fill "#groups-search" quiet`, `one-1 tap "One quiet corner"`. It says the group is private. `one-1 tap "#group-join"` turns into Requested.
4. `cora tap "#group-manage"`, `cora tap "Approve One Tester"`. After `one-1 reload`, the posts and the Members tab are there.
5. `one-1 tap "#group-write"`, `one-1 fill "#compose-text" "Hello quiet corner"`, `one-1 tap "#compose-send"`. The post is in the group and in Following, not in Everyone. Somebody outside sees it nowhere.
6. Reports: another member reports the post. `cora tap "#group-reports"`, `cora tap "#queue-row"`, `cora tap "radio:Hide"`, `cora fill "Note for the record (required)" "Not for this group"`, `cora tap "button:Hide"`. The post is gone for the others.
7. Remove: on Manage group, `cora tap "Remove One Tester"` and `cora tap "#manage-remove-confirm"`. One Tester's next tap on a post says it is in a private group, and the button is Ask to join, also in an open group.
8. Photo: on Manage group, `cora tap "#manage-photo"` and pick a file. The group page and Community show it. `cora tap "#manage-photo-remove"`, then `cora tap "#manage-photo-remove-confirm"`: the initials are back. One Tester has no such buttons.
9. Leave: `one-1 tap "#group-leave"`, then `one-1 tap "#group-leave-confirm"`.

## Gotchas

- An open screen doesn't change when somebody else does something. Reload it.
- `npm run member -- deliver` brings the notices about requests and answers at once.
- Somebody with fewer days sees how many they have and how many they need, not the form. An admin can always start a group. Somebody who owns one can start another, unless they had a recent warning or suspension.
- A new account can start five groups and join twenty in a day.

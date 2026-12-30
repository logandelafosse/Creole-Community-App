# CONTEXT: vocabulary

One word for one thing, in code, copy, issues, and conversation. Each term says what it is and what it is not; the "Not" line lists words and ideas to avoid for it.

The word **user** is banned except for the `auth.users` table. Say account, member, or actor.

## People and access

- **Visitor**: A person who has opened the app and has no session.
  - Not: A member. A visitor sees only the language choice and sign-in screens.
- **Account**: The private record of one person: sign-in methods, access state, UI language, roles. One row per person, keyed by `account_id`.
  - Not: A profile. Nobody else sees an account.
- **Identity**: One proof of who you are from one provider (email, Google, Apple, later Facebook), attached to an account.
  - Not: An account. One account can hold several identities.
- **Sign-in method**: A provider the app offers on the sign-in screen. The list is data, so Facebook is a row, not a code change.
  - Not: A password. The app has none (US-03).
- **Session**: A signed-in state on one phone.
  - Not: An account. Signing out ends the session, not the account.
- **Access state**: Where an account stands at the gate: `pending_age`, `pending_invite`, `pending_approval`, `pending_rules`, `active`, `suspended`, `deletion_pending`, `age_ineligible`.
  - Not: A role.
- **Onboarding gate**: The check that an account is `active` and has accepted the current rules version before it posts, comments, or messages (US-05).
  - Not: Profile completion. A member may skip the profile (US-07).
- **Invite code**: A code an admin creates that lets one or more accounts pass the gate while sign-up mode is `invite_only` (US-06).
  - Not: A sign-in code. The email code proves identity; the invite code grants entry.
- **Sign-up mode**: The community-wide setting `invite_only`, `approval`, or `open` (US-58).
  - Not: A per-account setting.
- **Community rules**: The versioned text every member accepts.
  - Not: The app stores' terms.
- **Rules acceptance**: The record that an account accepted a given rules version at a given time.
  - Not: A one-time event. A new version requires a new acceptance.
- **Community role**: A power held across the whole community: `moderator` or `admin`.
  - Not: An organizer or a page manager. Those are scoped to one group or one page.
- **Active day**: A calendar day on which a signed-in account opened the app. Counted once per day.
  - Not: Account age.
- **Actor**: Anything that authors posts and can be followed. Kind `member` or `page`.
  - Not: A group or a source.
- **Member**: An actor of kind `member`: the public face of one account.
  - Not: An account.
- **Robot**: One of three accounts of our own that try the app on a real server. Nobody who isn't a robot sees one.
- **Profile**: The fields a member shows: name, photo, bio, place, languages, Kouri-Vini level, professions.
  - Not: Account data.
- **Profession**: What a member says they do for work: up to three, from the app's list. Nobody checks it.
  - Not: An organization type, or a proof of training or a license.
- **Page**: An actor of kind `page` that represents an organization, business, artist, or source.
  - Not: A group. You follow a page; you join a group.
- **Organization**: The real-world body a page represents, with a type (for filtering) and contact details.
  - Not: A page role.
- **Directory**: The searchable list of pages that represent organizations and businesses (US-29).
  - Not: The library.
- **Find people**: The searchable list of members who chose a profession.
  - Not: The directory, and not a list of every member.
- **Directory entry**: One page as shown in the directory.
  - Not: A resource.
- **Page role**: A member's power over one page: `manager`.
  - Not: A community role.
- **Claim**: A member's request, with proof, to become manager of an unclaimed page (US-30).
  - Not: A report. A claim has its own queue.
- **Acting as**: The actor a member chooses as author when writing: self or a page they manage (US-31).
  - Not: Impersonation. The log always records the account behind the action.

## Community structure

- **Community**: Everyone and everything in the app. Also the tab that holds groups and the directory.
  - Not: A group.
- **Home**: The tab that shows the feed.
  - Not: A profile.
- **Group**: A space that members join and post into. Has a visibility and a join policy.
  - Not: An actor. A group never authors a post and cannot be followed.
- **Group visibility**: `public` (anyone can read its posts) or `private` (only members can read its posts).
  - Not: Join policy.
- **Join policy**: `open` (join at once) or `approval` (an organizer accepts a request).
  - Not: Visibility. A public group can require approval; a private one always does.
- **Membership**: The record that a member belongs to a group, with role `member`, `organizer`, or `owner`. Joining is how you follow a group (US-25).
  - Not: A follow. There is no separate group follow.
- **Join request**: A pending ask to join an approval group, or to come back to a group after a removal.
  - Not: An invite code.
- **Organizer**: A member who manages one group: approves requests, removes members, hides posts and comments in that group (US-28).
  - Not: A moderator. An organizer has no power outside the group.
- **Owner**: The one organizer who can name co-organizers and delete the group.
  - Not: An admin.
- **Follow**: A one-way subscription from a member to an actor. No approval (US-14).
  - Not: A membership.
- **Block**: A two-way wall between a member and an actor. Removes follows both ways and stops messages (US-53). A member's own block doesn't hide them from moderators and admins, or from a group's organizers inside that group.
  - Not: A mute.
- **Mute**: A one-way filter. You stop seeing the actor's posts and comments. The actor is not told (US-54). A source's page can't be muted.
  - Not: A block. A muted member can still message you and follow you.
- **Suggestion**: A page or group an admin picks for the onboarding screen (US-08).
  - Not: A recommendation computed from behavior.

## Content

- **Post**: One item an actor publishes: text, photos, a link, or a featured subject. Optionally placed in one group.
  - Not: An article, event, or resource. Those are subjects.
- **Subject**: The thing a post features: an article, an event, or a resource, pointed to by `subject_ref`.
  - Not: The post. Deleting the post does not delete the subject.
- **Subject preview**: The copy of title, teaser, and image stored on the post so the feed needs no join.
  - Not: The source of truth.
- **Revision**: A stored earlier version of a post, created by each edit (US-23). Visible to moderators only.
  - Not: A draft.
- **Edited**: The marker on a post that has at least one revision.
- **Comment**: A flat reply to a post. Not editable in v1.
  - Not: A post. No nesting.
- **Reaction**: One member's one-tap response to a post or a comment.
  - Not: A comment.
- **Content language**: The language tag an author puts on a post: `en`, `fr`, `lou`, or `es` (US-11).
  - Not: UI language. Content is never machine-translated.
- **Link preview**: The title, image, and site name fetched for a link in a post.
  - Not: A subject preview.
- **Share link**: An `https` link to a post that opens the app, or the store page when the app is not installed (US-21).
  - Not: A web page for the post. Posts are not viewable on the web.
- **Feed**: The scrolling list on the home tab. Two variants: Everyone and Following.
  - Not: A table. The feed is computed at read time.
- **Timeline**: Any ordered list of posts: `everyone`, `following`, `group`, or `actor`.
  - Not: The feed. The feed is two of the four timelines.
- **Feed item**: One row in a timeline: a post plus author, counts, and the viewer's own reaction.
  - Not: A post record.
- **Source**: A pipeline that brings outside items in and publishes them as a page.
  - Not: An actor. The page is the actor.
- **Source cap**: The largest number of posts per source per day that the Everyone timeline shows.
  - Not: A rate limit on members.
- **Article**: Metadata for one Jou Jòrdi piece: headline, teaser, author, date, image, section, URL.
  - Not: The full text. The app never stores or shows the body (US-34).
- **News**: The tab and the default section of Jou Jòrdi headlines.
  - Not: The feed.
- **Section**: One of the publisher's categories, under the publisher's own name for it.
  - Not: A group.
- **Read article**: The action that opens the publisher's live page: inside the app on phones, between the app's own bars, and in a new tab on the web, where the publisher's site can't be framed. Until Dec 28, 2026 it opened the phone's main browser; Logan changed that so that members stay in the app and the publisher still gets the page view.
  - Not: A copy of the article, or a browser for other links. We add no script or style of our own to the page and record nothing from it, though the page may see that it was opened from an app. Any other site opens in the phone's browser.
- **Subscribe**: The link out to the Jou Jòrdi subscription page (US-36).
  - Not: A follow.
- **Event**: A dated happening, online or in person, created by a member or imported from Jou Jòrdi.
  - Not: A post. A post announces an event.
- **RSVP**: A member's "Going" mark on an event.
  - Not: A calendar entry. Adding to the phone calendar is separate.
- **Resource**: One Nouzòt library entry: title, type, description, link out. One that is a YouTube video or playlist also plays in the app, in YouTube's own player, and one that is a Spotify podcast in Spotify's.
  - Not: An article.
- **Library**: The tab that lists resources.
  - Not: The directory.

## Messaging

- **Messages**: The tab that lists conversations.
  - Not: Notifications.
- **Conversation**: A private thread. Kind `direct` (two members) or `group_chat` (up to the configured limit).
  - Not: A group. A group chat has no posts, no organizer, and no visibility setting.
- **Participant**: A member in a conversation. The one who started a group chat is its creator, and the only one who can add others.
  - Not: A group member. Pages do not take part in conversations in v1.
- **Message**: One text item in a conversation.
  - Not: A post or a comment.
- **Send**: The action that delivers a message.
- **Read cursor**: The last message a participant has seen in a conversation. Unread counts derive from it.
  - Not: A read receipt shown to others.
- **Message policy**: A member's choice of who can message them: `everyone`, `following` (only people I follow), or `nobody` (US-45).
  - Not: A block. The policy is a default for strangers; a block is aimed at one actor.

## Safety, notifications and language

- **Admission**: The decision `allow`, `hold`, or `reject` that `moderation.admit()` returns for a write.
  - Not: Screening. Admission is synchronous.
- **Word filter**: The admin-edited list of blocked and held terms (US-50, US-60).
  - Not: Screening by the outside provider.
- **New-account limit**: A stricter rate limit that applies for an account's first days (US-51).
  - Not: A sanction.
- **Screening**: The asynchronous check of a post or comment by the outside moderation provider.
  - Not: Admission. Screening runs after the write returns.
- **Held**: The state of content that waits for screening or review. Only the author sees it.
  - Not: Hidden.
- **Hidden**: The state of content that a moderator or organizer removed from view.
  - Not: Deleted. Hidden content can be restored.
- **Report**: One member's flag on a post, comment, profile, or message, with a reason (US-52). The reporter is never shown to the reported member.
  - Not: A case.
- **Moderation case**: The unit of work in a queue. Groups all reports about one subject.
  - Not: A report.
- **Evidence**: The snapshot of a reported subject taken when the first report arrives. It survives deletion of the subject (US-56).
  - Not: The live content.
- **Moderation scope**: Where an action applies: `global` or one group.
  - Not: A role. A scope is checked against a role.
- **Moderation action**: One logged decision: `hide`, `restore`, `warn`, `suspend`, `dismiss`, `remove_member`. Append-only.
  - Not: A sanction. Some actions create a sanction.
- **Sanction**: A standing restriction on an account: a warning or a suspension with an end date.
  - Not: A block.
- **Notification**: A record that something relevant to you happened. Stored as type plus parameters.
  - Not: A push. A push is one delivery of a notification.
- **Push**: A notification delivered through the phone's system tray.
  - Not: The in-app list (US-49).
- **Preference**: One member-level choice owned by one module (a notification toggle, the message policy).
  - Not: A community setting.
- **Settings**: The one screen that lists every preference (US-63).
  - Not: A module.
- **UI language**: The language of the app's own labels: `en`, `fr`, `lou`, or `es`. Saved on the account (US-10). Spanish has no strings yet and shows English with the marker.
  - Not: Content language. Locale.
- **Locale**: The phone's regional formatting for dates and numbers.
  - Not: UI language. No phone offers a Kouri-Vini locale.
- **Checked term**: A Kouri-Vini or French label that a qualified speaker approved.
  - Not: A machine translation.
- **Deletion pending**: The 14-day state between a deletion request and the purge (US-61).
  - Not: Suspended.
- **Purge**: The irreversible removal of an account's data when the 14 days end.
  - Not: Soft delete.

## Help and feedback

- **Feedback**: A problem or an idea that a member or a visitor sends to the app team from Help and feedback. It becomes a public issue in this repo, in the sender's words and with nothing that says who sent it. Its text is never stored in the app's database.
  - Not: A report. A report flags content or a member for moderators; feedback is about the app itself.
- **Reference**: The code (`XXX-XXX`) a feedback item gets when the team receives it. The sender sees it and can quote it.
  - Not: The issue number. A reference gives no count of feedback away and opens nothing in the app.
- **Member code**: A short code (`M-` and five characters), one per account, that told the team which feedback items came from the same member. Off since feedback is public: a code would tie one person's issues together.
  - Not: An account ID or a reference. It names a member, not an item.

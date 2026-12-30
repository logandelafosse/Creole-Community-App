# Data and security

This document describes what data the Nouzòt app stores, who can see it, how long it's kept, and how the database enforces those rules. Read it before you change anything that reads or writes member data.

This is a description for developers. It isn't the privacy policy. The draft of that policy is in [Legal pages](legal/README.md).

## How access is enforced

Four layers protect member data:

1. **One exposed schema.** The data API serves only the `api` schema. The tables are in other schemas that clients can't reach.
2. **No direct writes.** Members have no permission to insert, update, or delete a row in any of the app's tables. Every change goes through a function in `api`. Photo files are the exception: the app uploads them to Supabase Storage, which has its own policies.
3. **Row-level security (RLS).** Every module table has RLS on, so a view shows only the rows that the caller may read. Most functions in `api` run with the owner's rights, so RLS doesn't filter what they read. Each one applies the rules itself.
4. **One rule for each question.** `content.visible_to` decides who sees a post, and `moderation.admit` decides whether a write is allowed. Other code asks them instead of repeating the rule.

Visitors who haven't signed in can call two database functions: one that lists the sign-in methods, and one that reads the feedback settings. If the owner allows it, they can also send feedback through the `send-feedback` Edge Function, which has its own limits.

For how a read and a write pass through these layers, see [Architecture](architecture.md#the-database).

## What's stored

The following table lists each schema and its main data. For the exact columns, see the migrations in `supabase/migrations/`.

| Schema | Main data |
| --- | --- |
| `identity` | Accounts and their access state, roles, days the app was opened, rules acceptances, invite code hashes, and Apple token references |
| `actors` | Member profiles (with what a member says they do for work), pages, page managers, and page claims |
| `media` | A record of each uploaded photo |
| `graph` | Follows, blocks, and mutes |
| `moderation` | Reports, cases, evidence, the action log, sanctions, rate limits, and the word filter |
| `feedback` | A record of each feedback item, without its text |
| `groups` | Groups, memberships, join requests, and who was removed |
| `messaging` | Conversations, messages, and read positions |
| `content` | Posts, earlier versions of edited posts, comments, reactions, and link previews |
| `feed` | Suggestions for new members |
| `events` | Events, RSVPs, and reminders |
| `library` | Learning resources |
| `sources` | Articles from outside feeds, and the state of each sync |
| `notifications` | The notification list, settings, push tokens, and the push queue |
| `kernel` | Configuration, events, job records, the keys of recent sends (IDs and a hash, no text), and the steps of an account purge |
| `ops` | Health checks and daily service measures |

Supabase Auth stores email addresses, sessions, and the name that Google or Apple shares in its own `auth` schema. Some details to know:

- Private messages are stored as plain text. They aren't end-to-end encrypted.
- The age check keeps the result, the method, and the time. It doesn't keep the birth month or year.
- Invite codes are stored as hashes.
- Events in `kernel.domain_events` hold IDs, never text that a member wrote.

## Roles

An account can hold these roles. Each one adds to what an ordinary member can do.

| Role | Scope | What it adds |
| --- | --- | --- |
| Group organizer | One group | Changes or removes the group's photo, accepts join requests, removes members (who come back only when an organizer accepts their request), and hides or restores posts and comments in that group |
| Group owner | One group | Everything an organizer does, and also names and removes organizers. An owner can't leave the group |
| Page manager | One page | Edits the page and posts as the page |
| Moderator | The whole community | Reviews reports and page claims, hides content, and warns or suspends members |
| Admin | The whole community | Everything a moderator does, and also manages invite codes, sign-up mode, approvals, roles, the community rules, and the word filter. Reads the moderation log, and can end a suspension early or remove a page's manager |

Nobody can open or decide a moderation case about themselves or about a page they manage. Only an admin can hide another admin's profile, and nobody can warn or suspend an admin.

The database checks the role in every function. Hiding a button in the app isn't a protection.

## Who can see what

In the following table, *members* means active accounts that accepted the current community rules.

| Data | Who can see it |
| --- | --- |
| Posts outside groups, or in a public group | Members |
| Posts in a private group | Members of that group |
| Held posts, comments, and events | The author. A moderator sees one only when a case is open for it |
| Earlier versions of a post | Moderators, and the organizers of the group for a post in a group |
| Profiles and pages, with the professions a member chose | Members |
| The list in Find people | Members. It has only people who chose a profession, and leaves out anyone the reader blocks or mutes, or who blocks the reader |
| Private messages | People in the conversation. In a group chat, a person sees messages sent since they joined, and who else is in it. Only the person who started the chat can add people, and a person who left can't be added again |
| A reported message | Also moderators, with up to five messages before it |
| The photos named in a moderation case | Also the moderators, admins, and group organizers who can open the case, even when the post is held, hidden, or in a private group they aren't in |
| Reports | Moderators see who reported. The reported member never does. An organizer sees reports about their group without the reporter's name |
| The proof sent with a page claim | Moderators. The person who made the claim can open only the photos they sent |
| A person's email address, and their name from Google or Apple | Admins, only while that person waits for approval |
| Who joined with an invite code | Admins. The name doesn't show while the person's account is waiting to be deleted |
| Photos | See [Photos](architecture.md#photos) |

Blocks and mutes change these answers. When one member blocks another, neither sees the other's posts, comments, or profile. In a group chat that both are in, neither sees the other's messages or sees the other listed. The other's name still shows in a direct conversation they already had, to an organizer who has that person's request to join a group, and in the lists that staff work from. A member who blocks a moderator or an admin still doesn't see them, but the moderator or admin keeps seeing that member's profile, posts, and comments. A group's organizers keep seeing that member in their group's posts, comments, and member list. This stops when the person is suspended or loses the role, and a block or mute that the staff member makes still hides the other. When a member mutes someone, only the member who muted stops seeing the other's posts and comments. Settings lists the people and pages a member blocks and mutes, so they can undo it. A member can block or mute someone whose account is suspended or waiting for deletion, and the block is there if they come back. A page that a source publishes as, such as the one behind News, can't be muted.

When a moderator hides a member's profile, other members don't see that person's name, photo, or follow lists anywhere, including in the list of people they block and in push notifications. The person still sees their own profile, posts, comments, and likes. While an account is suspended or waiting for deletion, its profile and follow lists aren't available to anyone else.

People who run the hosted project are outside these rules. Anyone with the database password or the service role key can read everything.

## Moderation

Content passes through these stages:

1. **Before it's saved.** `moderation.admit` rejects blocked words in any text except the note on a report, which may quote what was said. It holds a post, comment, or message that has a word on the hold list, and any post or comment from an account with a recent warning or suspension. Events follow the same rules through their post, and so does a change to an event's text or link. Other members don't see held text. For profile, page, and group text, a word on the hold list has no effect. A held post or comment opens a case for a moderator. A held message doesn't.
2. **After it's saved.** If screening is on, an outside provider checks posts and comments. A flag hides the content and opens a case. A pass releases text that was held only because of a recent warning or suspension, and closes its case. See [Content screening](integrations.md#content-screening).
3. **When a member reports it.** The database saves a copy as evidence and opens a case, or adds the report to an open one.
4. **When a moderator decides.** The moderator hides, restores, warns, suspends, or dismisses. Restoring held content publishes it; for an event, the people going are then told of a change that was waiting. The case of held content stays open until the content is published or hidden. Each action needs a note and is recorded in a log that can't be edited. A member who is warned, and the author of a hidden post or comment, get a notice that doesn't say who decided. They can't turn these notices off.

Most rate limits are stricter for accounts that are less than seven days old, and for accounts with a warning or suspension in the last 30 days. The number of events an account can create in a day is limited too. Changing or cancelling one isn't.

## How long data is kept

Scheduled jobs remove data when its time is over. The following periods are the defaults in `kernel.config`:

| Data | Kept for | Setting |
| --- | --- | --- |
| An account after its owner asks to delete it | 14 days | `identity.deletion_grace_days` |
| An account that failed the age check | 30 days | `identity.age_ineligible_retention_days` |
| An account that passed the age check but never entered an invite code | 7 days | `identity.pending_invite_days` |
| An uploaded photo that nothing uses. An open moderation case that names it counts as a use | 24 hours | `media.orphan_grace_hours` |
| Evidence about an erased account | 365 days | `moderation.evidence_retention_days` |
| Notifications in the app's list, seen or not | 90 days | `notifications.keep_days` |
| Delivered events (IDs only) | 90 days | `kernel.events_keep_days` |
| Records of scheduled jobs | 90 days | `ops.job_runs_keep_days` |
| The key of a post, comment, message, event, or group that was sent, with its result (IDs and a hash, no text) | 7 days | `kernel.request_keys_keep_days` |
| Daily service measures | 13 months | `ops.sli_daily_keep_months` |
| Reply address sent with feedback | 90 days | `feedback.reply_email_keep_days` |
| Feedback screenshots | 180 days | `feedback.screenshot_keep_days` |
| Records of feedback items | 365 days | `feedback.keep_days` |

Some data has no time limit:

- Private messages stay until the account of the person who wrote them is erased. A direct conversation goes, with both people's messages, when either account is erased.
- An event that couldn't be delivered stays until a person handles it. See [Outbox lag](runbook/outbox-lag.md).
- When a member deletes one of their own posts or comments, it disappears from the app at once. Its text, and the earlier versions of a post, stay in the database until the account is erased. An event's post can't be edited, and can't be deleted while the event is on: the member changes or cancels the event, and the people going are told. Once the event is over, or it's cancelled and the notice has gone out, the member can delete the post, and the event goes with it.
- An account that stops at the age step or the rules step, or that waits for an admin's decision, stays until someone deletes it. To delete one, see [Remove a member](operations.md#remove-a-member).
- Evidence from reports, and from holds, stays as long as the account exists. The 365 days start when the account is erased.
- The feedback settings cover the records in the database. The public GitHub issue that holds the text has no time limit. The app asks for it to be erased only when the member's account is erased.

## Account deletion

A member can delete their account in the app. It happens in two stages.

**At once.** The account moves to the `deletion_pending` state. The member's profile and the posts, comments, and messages under their own name stop showing to others, and every session ends. Posts and comments that they wrote as a page stay until the account is erased. The member can sign in again and cancel. After five requests in one day (`identity.deletion_requests_per_day`), the next cancel has to wait until the oldest of them is a day old; a request is never refused for that.

**After 14 days.** Once a day, the `delete-account` function takes each account whose time is over and does the following:

1. Asks Apple to revoke the Sign in with Apple token, if the project stored one. If that fails, the function tries again each day for three days, and then continues without it.
2. Deletes the account's files from every storage bucket.
3. Calls `kernel.purge_account`, which runs each module's purge step in one transaction and removes the sign-in record. If one step fails, no database rows are removed, and the next run tries again.

The purge also removes some things that involve other people: comments by others on the member's posts, RSVPs to events that the member created, and any conversation that's left with fewer than two people, including its remaining messages.

These things remain after an account is erased:

- Evidence from reports about the member, for 365 days. It still contains the text and profile as they were. That includes posts and comments the member wrote as a page.
- Cases about the member, and the reports that other members made.
- Groups that the member owned. The organizer who joined first becomes the owner. If there's no organizer, the group is archived.
- Pages that the member managed. If nobody else manages a page, it can be claimed again.
- The moderation log, without the account ID.
- The edit history of the member's feedback issues, which are public, until a person removes it. Copies that other people made of an issue stay too. See [GitHub for feedback](integrations.md#github-for-feedback).

The last admin can't delete their account.

**Delete user** in the Supabase dashboard skips all of this. Don't use it on a member. See [Remove a member](operations.md#remove-a-member).

If you add a table that holds member data, register a purge step for it in the same migration. For the pattern, see [ADR 0005](adr/0005-registries.md).

## Secrets

- Never commit a secret. The `secrets` CI job scans the whole Git history.
- Settings that start with `EXPO_PUBLIC_` are public, because they're inside the app.
- The service role key belongs only in Edge Functions and in owner scripts. `npm run build` and the `build` job in CI fail if one gets into the app. EAS builds don't run that check.
- Logs, events, and error reports never contain post text, message text, email addresses, or tokens. One exception can't be ruled out: a crash of native code, or an app that stopped answering, is reported with the system's own text, which the app can't filter ([Error reporting](integrations.md#error-reporting)).

For names and places, see [Where settings and secrets go](integrations.md#where-settings-and-secrets-go).

## Known limits

- Profile, page, and group photos are in a public bucket. Their addresses can't be guessed, and the app gives one only to members who can see the profile or group. But anyone who has an address can open it, even after the account asks for deletion.
- The link preview function checks an address before it opens it, but a site that changes its address between the two steps isn't caught. See [Link previews](agents/functions.md#link-previews-unfurl-link).

For the last full review, see [Security and performance review, December 2026](security/review-2026-12.md).

## Checks that protect data

These tests run on every pull request:

| Test | What it catches |
| --- | --- |
| `supabase/tests/000_invariants.test.sql` | A table without RLS, a function that the wrong role can call, and a write that skips `moderation.admit` |
| `supabase/tests/105_hidden_profiles.test.sql` | A view or function that shows a hidden member's name or picture |
| `supabase/tests/122_module_function_execute.test.sql` | A module function that members can call without a reason |
| `tools/release/check-export.js` | A server key inside the app |
| Gitleaks | A secret in the Git history |

## Who can see and do what

[Who can see and do what](security/access-rules.md) lists every function, view, table and row rule that a visitor or a member can reach, and the checks inside each function. A script writes it from the database, and CI fails when it's out of date.

## Report a security problem

This repository doesn't have a private channel for security reports yet. If you find a problem, don't publish the details. Open a GitHub issue that says only that you have a security report, and wait for the owner to contact you.

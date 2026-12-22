# Nouzòt Privacy Policy

> **DRAFT for lawyer review (K108). Not legal advice. Not yet published.**
> Lines marked `[TODO(owner): ...]` wait for an owner decision.

**Effective date:** [TODO(owner): effective date]
**Who runs Nouzòt:** [TODO(owner): legal entity or operator name and mailing address]
**Contact:** [TODO(owner): support email address]. See also the [contact page](contact.md).

Nouzòt is a community app for people connected to Louisiana Creole language and culture. It is for adults only (18 and over). This page explains what we collect, why, who can see it, how long we keep it, and how you can delete it.

## 1. What we collect

**Sign-in.** You sign in with Google, Apple, or a code we send to your email. We receive your email address and an account identifier from the sign-in provider. We do not see your Google or Apple password.

**Age check.** You enter your birth month and year. The app can also ask Apple or Google whether the store knows you are an adult. We keep only the result (adult or not), how it was decided (you told us, or the store told us), and the time. **We do not keep your birth month or year.** If the result is "not an adult", the account is closed. We erase it after 30 days.

**Your profile.** Display name, short bio, place, the languages you use, how well you speak Kouri-Vini, and a profile photo. All are optional except the display name.

**What you post.** Posts (text, photos, a link), comments, reactions, events you create and your replies to events, and groups you create or join. If you edit a post, we keep the earlier versions; only moderators can see them.

**Messages.** Private messages (direct and group chats) are stored as plain text on our servers. They are not end-to-end encrypted. The people in the conversation can read them. A moderator can see a message only if someone reports it (see section 5).

**Who you follow, block, or mute.** Stored so the app can hide or show content correctly.

**Reports and moderation.** If you report something, we keep your report (the reason and your note). When content is reported, we keep a copy of it as evidence (see section 5).

**Phone notifications.** If you allow notifications, we store your device's push token and whether the device is iOS or Android. Notification text is created on our server and sent through Expo's push service, then to Apple or Google. A message notification shows the sender's name, never the message text.

**Page claims.** If you ask to claim a page (for example an organization's page), you may send proof text and photos. Proof photos are private. Only you and moderators can see them.

**Usage.** We record the days you opened the app (a list of dates). We keep records of our own server jobs for 90 days, and daily service-health figures for 13 months. These hold job names, status and counts, not your content.

**Photos.** The app shrinks each photo and removes its metadata (such as location and camera details) before upload.

**What we do not collect.** The app does not use advertising or analytics tools. It does not track you across other apps or websites. [TODO(owner): confirm this line again before publishing. Crash reporting is not connected yet; if Sentry or a similar tool is turned on before launch, add it here.]

## 2. Why we use it

- To run the app: sign you in, show your profile, posts, groups and events, and deliver messages and notifications.
- To keep the community safe: check that you are an adult, apply the community rules, review reports, and stop abuse.
- To run and protect our service: fix problems and watch that our systems work.

We do not sell your data.

## 3. Who can see what

- **Other members** see your display name, bio, place, languages, photo, and posts, comments, and events, as the visibility rules allow (for example, posts in a private group are for that group's members). Blocked members are hidden both ways.
- **Moderators and admins** see reported content, the evidence copy, and the moderation log. Admins can see the email address of a person waiting for approval.
- **Only the people in a conversation** see its messages, apart from reports (section 5).
- **Photos.** Profile photos, group photos and post photos are stored in a public bucket. Anyone who has a photo's web address can open it, without signing in. The addresses are long and random, but anyone you share one with can pass it on. [TODO(owner): #169. Post photos are planned to move to a private bucket served by short-lived links; avatars and group photos will stay public by address. Update this paragraph when #169 is decided and shipped.] Claim proof photos are private.
- **Outside content.** Posts from Jou Jòrdi and Nouzòt pages are not written by members. We import their article headlines, short teasers, links and event details from their public feeds. We do not import full article text.

## 4. Companies that help us

- **Supabase** hosts our database, sign-in, file storage, and server functions in the United States (us-east-1, Virginia).
- **Expo** delivers push notifications, through Apple's and Google's notification services.
- **Google and Apple** provide sign-in, and (on supported phones) the age signal.
- **An outside screening provider** [TODO(owner): provider name] checks the text of new and edited **posts and comments** (including the text of an event you create, which is screened through its announcement post) for harmful content. The text is sent to this provider. **Private messages are never sent to screening.** Until a provider is switched on, no text is sent.
- **Link previews.** When you add a link to a post, our server visits that web page to read its title, picture and site name. The page's owner may see a visit from our server, not from you.

[TODO(owner): list any other service added before launch, for example error reporting.]

## 5. Reports, evidence, and safety records

When someone reports a post, comment, profile or message, we save a snapshot of it as evidence so moderators can review it even if it is edited or deleted. For a message report, the snapshot holds the reported message and up to five messages before it.

When an account is erased:

- Reports that account filed are deleted.
- Moderation log entries are kept, but the account identifier is removed from them.
- Evidence about that account is kept for **[365 days]** (a setting we can change), then deleted. During this time the account identifier is replaced with a marker that no longer points to anyone.
- [TODO(owner): K95. Final wording of the evidence retention period and of what happens to evidence about content from accounts that are not erased. Today evidence about a still-active member has no end date.]

## 6. How long we keep data

| Data | How long |
| --- | --- |
| Your account, profile, posts, comments, messages, photos, follows, memberships | Until you delete your account, then erased (section 7) |
| Posts and comments you delete yourself | Hidden at once; the text stays in our database until your account is erased |
| Earlier versions of edited posts | Until your account is erased |
| Push tokens | Removed when you sign out of the app (if the phone is online) or request deletion |
| Photos nothing uses any more | Removed by a daily job once they have been unused for 24 hours |
| Moderation evidence about an erased account | [365 days], then deleted |
| Moderation log (without account identifiers) | [TODO(owner): K95. Kept without an end date today] |
| Server job records | 90 days |
| Daily service-health figures | 13 months |
| Account closed because of the age check | 30 days, then erased |
| Sign-up waiting for an invite or approval | Erased after about 7 days if you never get in |
| Backups | [TODO(owner): backup period at our hosting plan; confirm with Supabase] |

## 7. Deleting your account

In the app: Settings, then Delete account. Your profile, posts, comments and messages are **hidden at once** and you are signed out everywhere. You have **14 days** to change your mind: sign in again and choose "cancel". After 14 days the account is erased by a daily job, so it can take a day or two longer. If you signed in with Apple, we also ask Apple to revoke the link between Nouzòt and your Apple account.

Without the app: see the [delete account page](delete-account.md).

What erasing means: we delete your profile, posts, comments, reactions, messages, photos, follows, blocks, mutes, group memberships, events, notifications, push tokens, and your sign-in record. If you owned a group, it passes to its longest-serving organizer, or it is archived if there is none. A direct conversation ends if fewer than two people remain, and the other person's messages in it go with it. Exceptions are in section 5 and 6.

## 8. Your choices and rights

You can change or remove your profile details in the app, delete your posts, switch notification types off, block or mute members, and delete your account. To ask for a copy of your data, or to correct or delete data you cannot reach in the app, write to us at [TODO(owner): support email address]. [TODO(owner): rights language for residents of Louisiana, other US states, and the EU or UK, as the lawyer advises.]

## 9. Children

Nouzòt is for people 18 and over. We do not knowingly keep an account for someone under 18. If you think a minor has an account, tell us (see the contact page) and we will close it.

## 10. Security

Data is sent over encrypted connections. Access to our database and files is limited by rules that check who you are. No system is perfectly safe, so we cannot promise absolute security. [TODO(owner): breach notice wording, if the lawyer asks for it.]

## 11. Changes and contact

If we change this policy in a way that matters, we will tell members in the app before it applies. [TODO(owner): change-notice method.] Questions: see the [contact page](contact.md).

**Governing law:** [TODO(owner): Louisiana, to be confirmed by the lawyer]

# Nouzòt Privacy Policy

> **DRAFT for lawyer review (K108). Not legal advice. Not yet published.**
> Lines marked `[TODO(owner): ...]` wait for an owner decision.

**Effective date:** [TODO(owner): effective date]
**Who runs Nouzòt:** [TODO(owner): legal entity or operator name and mailing address]
**Contact:** [TODO(owner): support email address]. See also the [contact page](contact.md).

Nouzòt is a community app for people connected to Louisiana Creole language and culture. It is for adults only (18 and over). This page explains what we collect, why, who can see it, how long we keep it, and how you can delete it.

## 1. What we collect

**Sign-in.** You sign in with Google, Apple, or a code we send to your email. We receive your email address and an account identifier from the sign-in provider. We do not see your Google or Apple password. With Google, our sign-in service (Supabase) may also store the profile data Google sends, normally your name and the web address of your picture. [TODO(owner): confirm with Supabase what Google profile data is stored.] With Apple, the app asks for your full name and email address. If you sign in with Apple, we also store an Apple refresh token, encrypted, only so we can cancel the Apple sign-in link when you delete your account (section 7). We also keep your chosen app language (English, French or Kouri-Vini) and the times you accepted the community rules.

**Age check.** You enter your birth month and year. The app can also ask Apple or Google whether the store knows you are an adult. We keep only the result (adult or not), how it was decided (you told us, or the store told us), and the time. **We do not keep your birth month or year.** If the result is "not an adult", the account is closed. We erase it after 30 days.

**Your profile.** Display name, short bio, place, the languages you use, how well you speak Kouri-Vini, what you do for work (up to three professions from our list), and a profile photo. All are optional except the display name. [TODO(owner): confirm the words about professions here and in section 3.]

**Sign-up records.** The invite code you used, the times you entered a code (to limit guessing), and counters that limit how fast you can post or report. These are kept with your account and erased with it.

**What you post.** Posts (text, photos, a link), comments, reactions, events you create and your replies to events, and groups you create or join, including your requests to join a group. If you edit a post, we keep the earlier versions; only moderators can see them.

**Messages.** Private messages (direct and group chats) are stored as plain text on our servers. They are not end-to-end encrypted. The people in the conversation can read them. A moderator can see a message only if someone reports it (see section 5).

**Who you follow, block, or mute.** Stored so the app can hide or show content correctly.

**Settings and inbox.** Your notification settings, your message settings (who may write to you), the notifications in your in-app inbox, and the reminders we send for events you answered.

**Reports and moderation.** If you report something, we keep your report (the reason and your note). When content is reported, we keep a copy of it as evidence (see section 5).

**Phone notifications.** If you allow notifications, we store your device's push token and whether the device is iOS or Android. Notification text is created on our server and sent through Expo's push service, then to Apple or Google. A message notification shows the sender's name, never the message text.

**Feedback about the app.** What you write in Help and feedback is published on GitHub, a website anyone can read, in your own words. The app tells you so before you send. It adds the app's version, your phone's system version or your browser, and a reference. It does not add your name, your email address or your phone's model, and it asks you to change a text that seems to identify someone. Our own database keeps that your account sent it, whether we may email you, and your screenshots, which are private. For feedback sent without signing in, it keeps a scrambled form of a random number for this install and of your IP address, and your email address if you gave one. If your account is erased, we replace the text on GitHub, but GitHub can keep earlier versions until we remove them, and other people may have copied it. [TODO(owner): confirm these words before feedback is turned on for members.]

**Page claims.** If you ask to claim a page (for example an organization's page), you may send proof text and photos. Proof photos are private. Only you, moderators and admins can see them.

**Usage and logs.** We record the days you opened the app (a list of dates). We keep records of our own server jobs for 90 days, and daily service-health figures for 13 months. These hold job names, status and counts, not your content. Other logs also exist. Our sign-in service keeps your sessions and an audit log of sign-in events, which may include your IP address. Our server functions write logs that can contain account identifiers (for example when an account is erased). Our internal event log records what happens in the app (for example "a post was created") with identifiers only, not your text. We delete an entry 90 days after it has been handled; one that could not be handled stays until we fix it. [TODO(owner): what our hosting provider keeps in its own logs (IP addresses, device details, request records) and for how long.]

**Photos.** The app shrinks each photo and removes its metadata (such as location and camera details) before upload.

**Crash and error reports.** When the phone app crashes or hits an error, it sends us a report: the error and where in the app's code it happened, the app's version, and facts about your phone (such as its model and system version). It also sends when the app is opened and closed, so we can see how often a version crashes. These reports carry a random number for this install of the app. We do not add your name, email address, account, posts or messages to them. The text of an error is technical, and we remove email addresses, sign-in keys and account identifiers that we recognize in it. When the phone's own system code crashes, or the app stops answering, the report goes out without that step. [TODO(owner): confirm before publishing. Reports are sent only by builds with crash reporting turned on.]

**Whether the app works.** The phone app counts whether the main things people do in it work: signing in, entering a join code, opening Home, posting, sending a photo, commenting, sending a message, joining a group, saying you are going to an event, blocking, reporting, and deleting an account. Each count says which of these it was, whether it worked, the reason if it did not, how long it took and when, the app's version, and whether the phone is an iPhone or an Android phone. It does not say who you are, which phone it came from, or anything you wrote, opened or reported. [TODO(owner): confirm before publishing.]

**How fast the app is.** When a screen opens, the phone app may tell us how long it took: which kind of screen it was (for example "a post", not which post), how long each request to our server or to another website took and whether it worked, how long the app took to show its first screen, how smoothly it drew, when this was, the app's version, and whether the phone is an iPhone or an Android phone. We do this for about one opening in ten. It does not say who you are, which phone it came from, which website it was, or anything you wrote, opened or looked for. If the phone's own system code crashes, that crash report can be matched to the screen that was open. [TODO(owner): confirm before publishing.]

**What we do not collect.** The app does not use advertising tools, and it does not follow what you do: it only counts and times what is described above. It does not track you across other apps or websites. [TODO(owner): confirm this line again before publishing.]

## 2. Why we use it

- To run the app: sign you in, show your profile, posts, groups and events, and deliver messages and notifications.
- To keep the community safe: check that you are an adult, apply the community rules, review reports, and stop abuse.
- To run and protect our service: fix problems and watch that our systems work.

We do not sell your data.

## 3. Who can see what

- **Other members** see your display name, bio, place, languages, professions, photo, and posts, comments, and events, as the visibility rules allow (for example, posts in a private group are for that group's members). Blocked members are hidden both ways, with one exception: moderators and admins can still see the profile and posts of a member who blocks them, and a group's organizers can still see that member's posts, comments and membership in their group.
- **Finding people by profession.** If you choose a profession, other members can find you in a list by your profession, name or place. If you choose none, you are not in that list. We do not check professions.
- **Moderators and admins** see reported content, the evidence copy, and the moderation log. A report about content in a group also goes to that group's queue, where the group's organizers can read it, as well as to the global queue. Admins can see the email address of a person waiting for approval. Admins can see which invite code a member joined with.
- **Only the people in a conversation** see its messages, apart from reports (section 5).
- **Photos.** Post photos are private. The app opens them through links that stop working after 15 minutes, and only for people who can see the post and for people who can open a moderation case that names the photo: moderators and admins, and a group's organizers for a case in their group. Those who can open the case can open the photo even if the post is held for review, hidden, deleted, or in a private group they are not in, for as long as the case keeps its evidence. A link opened before a post was hidden or deleted can keep working until it runs out. When you delete a post, its photo files are removed by a daily cleanup, usually within two days (longer if many files are waiting), unless a moderator report about the post or one of its comments is kept; then they stay until your account is erased (section 7). Profile photos and group photos are stored in a public bucket: anyone who has their web address can open them, without signing in. Each address contains your account identifier and a random part. It cannot be guessed, but anyone who has it can open it and pass it on. Claim proof photos are private.
- **Outside content.** Posts from Jou Jòrdi and Nouzòt pages are not written by members. We import their article headlines, short teasers, links and event details from their public feeds. We do not import full article text. When you open an article, the app shows the publisher's own web page (section 4). Likes and comments on it stay in Nouzòt; the publisher's site does not get them. The Nouzòt import also creates directory pages for organizations and shops, with their contact details, and library resources.

## 4. Companies that help us

- **Supabase** hosts our database, sign-in, file storage, and server functions in the United States (us-east-1, Virginia).
- **Expo** delivers push notifications, through Apple's and Google's notification services.
- **Google and Apple** provide sign-in, and (on supported phones) the age signal.
- **An outside screening provider** [TODO(owner): provider name] checks the text of new and edited **posts and comments** (including the text of an event you create, which is screened through its announcement post) for harmful content. The text is sent to this provider. **Private messages are never sent to screening.** Until a provider is switched on, no text is sent.
- **Link previews and outside images.** When you add a link to a post, our server visits that web page to read its title, picture and site name. The page's owner may see a visit from our server. The picture itself is not copied: your phone loads it straight from the other site when a preview, an outside article or a library resource is shown. That site can then see your IP address and your device. The same is true for readers of your post.
- **Articles you open.** When you open an article, your phone loads the page straight from the publisher's site (for example Jou Jòrdi), inside the app; on the web it opens in a new tab. The publisher sees the visit as it would from any browser: your IP address, your device, and the page you read. The site, and services it uses, can set cookies that stay on your phone, and the publisher's own privacy policy applies to them. We add no script of our own to the page, we do not record what you do on it, and we do not send the publisher your name or account. The page may be able to see that it was opened from an app. The page is not loaded until you open the article.
- **YouTube videos you play.** Some library resources are videos on YouTube, a service of Google. When you press play, your phone or browser loads YouTube's own player inside the app. YouTube then gets your IP address, facts about your device, the video you play, and the name of the app it plays in, and it can keep data on your device and show ads. We do not send YouTube your name or account, and we do not record what you watch. The player is not loaded until you press play, but the video's picture, shown before that, also comes from YouTube. [Google's privacy policy](https://policies.google.com/privacy) and [YouTube's terms](https://www.youtube.com/t/terms) apply to the player.
- **Spotify podcasts you play.** Some library resources are podcasts on Spotify. When you press play, your phone or browser loads Spotify's own player inside the app. Spotify then gets your IP address, facts about your device, the name of the app it plays in, the podcast you play and how you use the player. It can show ads, and it can keep data on your device, such as cookies. We do not send Spotify your name or account, and we do not record what you listen to. The player is not loaded until you press play. [Spotify's privacy policy](https://www.spotify.com/legal/privacy-policy/) applies to the player.
- **GitHub** publishes the feedback you send about the app (section 1). [TODO(owner): confirm.]
- **Sentry** receives the phone app's crash and error reports, its counts of what works, and its times (section 1), in the United States. [TODO(owner): confirm that crash reporting is on at launch, that Sentry does not store IP addresses, and how long it keeps reports.]
- **Backblaze** keeps a backup copy of profile, page, group and post photos, in a private store in the United States. Claim proof photos and feedback screenshots are not copied. [TODO(owner): confirm that the backup is on at launch, and the region.]

[TODO(owner): list any other service added before launch.]

## 5. Reports, evidence, and safety records

When someone reports a post, comment, profile or message, or when we hold a post, comment or event for review, we save a snapshot of it as evidence so moderators can review it even if it is edited or deleted. For a message report, the snapshot holds the reported message and up to five messages before it.

When an account is erased:

- Reports that account filed are deleted.
- Moderation log entries are kept, but the account identifier is removed from them.
- Evidence about that account is kept for **[365 days]** (a setting we can change), then deleted. During this time the account identifier is not removed. The former member's internal profile identifier stays in the evidence, but it no longer points to anyone. **The kept copy is not anonymous:** it still holds the display name, bio, place, languages and professions, and the post text, as they were when the copy was made.
- Comments other people wrote on your posts are erased with your posts.
- [TODO(owner): K95. Final wording of the evidence retention period and of what happens to evidence about content from accounts that are not erased. Today evidence about a still-active member has no end date.]

## 6. How long we keep data

| Data | How long |
| --- | --- |
| Your account, profile, posts, comments, messages, photos, follows, memberships | Until you delete your account, then erased (section 7) |
| Posts and comments you delete yourself | Hidden at once; the text stays in our database until your account is erased. Photos are not hidden: see section 3 |
| Earlier versions of edited posts | Until your account is erased |
| Push tokens | Removed when you sign out of the app (if the phone is online), when you request deletion, when Expo reports the device gone, or when you have used the app on ten other devices since |
| Photos nothing uses any more | Removed by a daily job once they have been unused for 24 hours. A photo named in an open moderation case, such as a reported profile photo you have since replaced, counts as in use until the case is closed |
| Moderation evidence about an erased account | [365 days], then deleted |
| Moderation log (without account identifiers) | [TODO(owner): K95. Kept without an end date today] |
| Server job records | 90 days |
| Daily service-health figures | 13 months |
| Account closed because of the age check | 30 days, then erased |
| Sign-up waiting for an invite | Erased after 7 days (at the next daily cleanup, or up to four days later if we first have to cancel the link with your Apple account) if you never get in |
| Sign-up waiting for approval | No end date while it waits. If it is turned down, it is erased at the next daily cleanup |
| Sign-in service sessions and audit log; server function logs | Audit log rows naming your account are erased with it. [TODO(owner): how long sessions and logs are kept, and the hosting provider's own logs] |
| Notifications in your in-app inbox | 90 days |
| Internal event log | 90 days after an entry has been handled. An entry that could not be handled stays until we fix it. When your account is erased, your account identifier in it is replaced by an empty one |
| Backup copies of photos | About 15 days after the photo itself is erased, then deleted |
| Database backups | [TODO(owner): backup period at our hosting plan; confirm with Supabase] |

## 7. Deleting your account

In the app: Settings, then Delete account. Your profile, posts, comments and messages are **hidden at once** and you are signed out everywhere. Your post photos stop opening for others at the same time (a link someone already opened can work for up to 15 more minutes), except for the people who can open a moderation case that names the photo: they can still open it until the account is erased (section 3). **Your profile photo and group photos are not covered by this:** they stay readable by their web address until the erasure (section 3). You have **14 days** to change your mind: sign in again and choose "cancel". After 14 days the account is erased by a job that runs every day at 09:00 UTC. A run erases at most 100 accounts, so a busy day can push some to the next day. If you signed in with Apple, we first ask Apple to revoke the link between Nouzòt and your Apple account. If Apple does not answer, we retry each day and wait up to 3 more days, then erase the account anyway. The only account that is never erased is the last remaining admin.

Without the app: see the [delete account page](delete-account.md).

What erasing means: we delete your profile, posts, comments, reactions, messages, photos, follows, blocks, mutes, group memberships, events, notifications, push tokens, and your sign-in record, and the sign-in audit rows that name you. If you owned a group, it passes to its longest-serving organizer, or it is archived if there is none. A direct conversation ends if fewer than two people remain, and the other person's messages in it go with it. Exceptions are in section 5 and 6.

## 8. Your choices and rights

You can change or remove your profile details in the app, delete your posts, switch notification types off (except a warning, or a notice that something of yours was hidden), block or mute members, and delete your account. To ask for a copy of your data, or to correct or delete data you cannot reach in the app, write to us at [TODO(owner): support email address]. [TODO(owner): rights language for residents of Louisiana, other US states, and the EU or UK, as the lawyer advises.]

## 9. Children

Nouzòt is for people 18 and over. We do not knowingly keep an account for someone under 18. If you think a minor has an account, tell us (see the contact page) and we will close it.

## 10. Security

Data is sent over encrypted connections. Access to our database and files is limited by rules that check who you are. No system is perfectly safe, so we cannot promise absolute security. [TODO(owner): breach notice wording, if the lawyer asks for it.]

## 11. Changes and contact

If we change this policy in a way that matters, we will tell members in the app before it applies. [TODO(owner): change-notice method.] Questions: see the [contact page](contact.md).

**Governing law:** [TODO(owner): Louisiana, to be confirmed by the lawyer]

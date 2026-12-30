# Integrations

This document describes every outside service that the Nouzòt app uses. For each one, it says what the service does, what data it receives, where the code and settings are, and whether it's on.

For how the parts fit together, see [Architecture](architecture.md).

## Integration status

There are two hosted Supabase projects, one for development and one for production. Neither is open to members. The development project has the database schema and the Edge Functions. The production project is empty.

The following table shows the state of each integration on December 29, 2026. What works or is on is so on the development project only.

| Integration | Used for | State |
| --- | --- | --- |
| [Supabase](#supabase) | Database, accounts, files, live messages, and functions | Works |
| [Email](#email-for-sign-in-codes) | Sign-in codes | Works |
| [Google sign-in](#google-sign-in) | Signing in | Built, needs hosted setup |
| [Apple sign-in](#apple-sign-in) | Signing in, and ending the link when an account is deleted | Built, needs hosted setup |
| [App store age signals](#app-store-age-signals) | Checking that a person is an adult | Built, needs store setup |
| [Expo](#expo) | Builds and push notifications | Android test builds work, push isn't set up |
| [Content screening](#content-screening) | Checking posts and comments for harmful text | Built, no provider confirmed |
| [Link previews](#link-previews) | Showing the title and picture of a link | Deployed |
| [Jou Jòrdi](#jou-jòrdi) | News articles and events | Built, with every feed switched off |
| [Nouzòt catalog](#nouzòt-catalog) | Learning resources and directory pages | Built, waiting for the export address |
| [Spotify](#spotify) | Playing the library's podcasts in the app | Built, no setup needed, to be checked on a phone |
| [YouTube](#youtube) | Playing the library's videos in the app | Built, no setup needed, to be checked on a phone |
| [GitHub](#github-for-feedback) | Receiving feedback from the app | Built, not turned on |
| [Calendars](#calendars) | Adding an event to a calendar | Works, no setup needed |
| [Health alerts](#health-alerts) | Telling the operator that something stopped | On, with Sentry only |
| [Photo backup](#photo-backup) | Keeping a second copy of photos | Built, not turned on |
| [Error reporting](#error-reporting) | Reporting crashes and errors of the phone app | On in the Android test builds |
| [Share links](#share-links) | Opening a shared post in the app | The app makes links, but the site that opens them isn't built |
| [Web hosting](#web-hosting) | Serving the web app | No host chosen |

The app works without the services that are off. Most Edge Functions do nothing, or answer that they aren't set up, until their secret is set.

The steps to turn on each service need the owner's accounts. They're in [Sign-in setup](setup/auth.md) and [Session facts](agents/session-facts.md).

## Where settings and secrets go

Each kind of setting has one place:

| Kind | Place | Examples |
| --- | --- | --- |
| Public app settings | Build environment, with names that start with `EXPO_PUBLIC_` | Supabase address and publishable key |
| Function secrets | Supabase function secrets | `KV_CRON_SECRET`, `KV_SCREENING_API_KEY` |
| Addresses for scheduled jobs | Supabase Vault | `kv_functions_url`, `kv_cron_secret` |
| Limits and switches | Rows in `kernel.config` | `sources.sync_interval_minutes` |
| Feed addresses | The `sources.feeds` table, and the `config` column of `sources.sources` | `feed_url`, `export_url` |

A value in an `EXPO_PUBLIC_` variable ends up inside the app, where anyone can read it. Never put a secret there. The build check in `tools/release/check-export.js` fails if a server key gets into the app.

For every secret's name and purpose, see [Server-only secrets](agents/session-facts.md#server-only-secrets-supabase-function-secrets). Secret values never go in the repository.

## Supabase

Supabase hosts the whole backend.

| Product | What the app uses it for |
| --- | --- |
| Postgres | All data and almost all rules |
| Data API | Reads and writes through the `api` schema |
| Auth | Accounts and sessions |
| Storage | Photos, in four buckets |
| Realtime | Telling the app about new messages |
| Edge Functions | Calls that need a secret or an outside service |
| Vault | Secrets that scheduled jobs use |

The migrations also use the Postgres extensions `pg_cron`, for scheduled jobs, `pg_net`, for calling functions, and `unaccent` and `pg_trgm`, for search.

- **Data it receives:** everything that members enter, including private messages. Messages are stored as plain text and aren't end-to-end encrypted.
- **Client code:** `packages/kernel/src/supabase.ts` is the only wrapper around the Supabase library, and `apps/mobile/src/session.ts` creates the client.
- **Server code:** `supabase/migrations/` and `supabase/functions/`.
- **Settings:** `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. `supabase/config.toml` configures the local stack only, and isn't applied to hosted projects.
- **Status:** the development project has the schema, the functions, and the Vault secrets, so its scheduled jobs run. The production project has none of them yet.

The local stack runs without Edge Functions. Features that depend on them, such as link previews and feedback, don't work against a local database.

## Email for sign-in codes

A person who signs in with email gets a six-digit code that works for one hour. The app has no passwords, and the database keeps Supabase Auth's password column empty, so a password sign-in never succeeds. Supabase Auth creates the code and sends the message.

While a code is out, the device keeps the email address and the time it was sent, so a person who leaves the app to read the message returns to the code step. The app deletes both when someone signs in or out, when the person picks a different address, and the next time the app opens after the hour is up. It never stores the code. See `apps/mobile/src/gate/sentCode.ts`.

- **Service:** [Resend](https://resend.com/), as the custom SMTP server for Supabase Auth. Messages are sent from the `mail.nouzot.app` domain.
- **Data it receives:** the person's email address, and the message with the code.
- **Code:** `packages/identity/src/emailCode.ts` for the client, and `supabase/templates/email-code.html` for the message.
- **Settings:** in the Supabase dashboard, not in the repository. See [Email code](setup/auth.md#email-code-k28).
- **Status:** works on the development project. The local stack doesn't send email. It catches every message at `http://127.0.0.1:54324`.

## Google sign-in

Google sign-in uses Supabase Auth's OAuth flow. Phones open a browser window and return to the app with a one-time code. The web app redirects to Google and back.

- **Data exchanged:** Google learns that the person signed in to the app. Supabase Auth receives the person's email address and an account identifier from Google, and it might also receive their name and picture.
- **Code:** `packages/identity/src/signIn.ts` and `packages/identity/src/native.ts`.
- **Settings:** the provider keys go in the Supabase dashboard. See [Google](setup/auth.md#google-k27).
- **Status:** built. It needs provider keys on each hosted project, and it's off on the local stack.

The `identity.sign_in_methods` table lists the sign-in buttons that the app shows. On a hosted project, the Google and Apple buttons show by default. To hide one until its keys are in place, set its `enabled` column to `false`. This doesn't need a release.

## Apple sign-in

On an iPhone, the app uses Apple's own sign-in sheet. On Android, on the web, and in Expo Go, it uses the same browser flow as Google.

Apple requires an app to end the Sign in with Apple link when a person deletes their account. To do that, the app keeps a token from Apple:

1. After a sign-in on an iPhone, the app sends Apple's one-time code to the `apple-token` function.
2. The function exchanges the code with Apple and stores the token in Supabase Vault.
3. When the account is erased, the `delete-account` function asks Apple to revoke the token.

- **Data exchanged:** Apple learns that the person signed in to the app. The app asks Apple for the person's name and email address.
- **Code:** `packages/identity/src/native.ts`, `supabase/functions/apple-token/`, `supabase/functions/delete-account/`, and `supabase/functions/_shared/apple.ts`.
- **Settings:** the provider keys go in the Supabase dashboard. The function secrets are `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, and `APPLE_CLIENT_ID`. See [Apple](setup/auth.md#apple-k27) and [Turning on Apple token revocation](agents/session-facts.md#turning-on-apple-token-revocation-needs-logan-before-beta-builds-k105).
- **Status:** built. It needs an Apple Developer account and keys.

Sign-ins on Android and the web don't give the app a token, so there's nothing to revoke for those accounts.

## App store age signals

Members must be 18 or older. During sign-up, the person enters a birth month and year, and the app can also ask the phone's app store whether the person is an adult. This uses Apple's Declared Age Range and Google's Play Age Signals.

- **Data exchanged:** the store answers with an age range, if the person agrees to share it. The app keeps the result, the method, and the time. It doesn't keep the birth month or year.
- **Code:** `readStoreAgeSignal` in `packages/identity/src/native.ts`, through the `expo-age-range` module.
- **Settings:** an entitlement in `apps/mobile/app.config.ts`, and a capability in the Apple Developer account. See [Store age signals](setup/auth.md#store-age-signals-k29).
- **Status:** built. If the signal is missing, declined, or fails, the entered month and year decide alone. If the store says that the person is under 18, the app refuses the account, whatever they entered.

## Expo

The app is built with the [Expo](https://docs.expo.dev/) framework. Two Expo services are also involved:

- **EAS Build** makes the app files for phones. The build profiles are in `apps/mobile/eas.json`.
- **Expo's push service** delivers push notifications. It passes them to Apple Push Notification service for iPhones and to Firebase Cloud Messaging for Android.

Push works as follows:

1. When a member allows notifications, the app gets a push token from Expo and stores it in the database.
2. The `send-push` function sends each notification to Expo.
3. The function later asks Expo for delivery receipts, and deletes the tokens of devices that no longer have the app.

- **Data it receives:** the push token, the notification's text, such as "Ana sent you a message," and the IDs that open the right screen. The text can include a member's or a group's name. It never includes what a message says.
- **Code:** `packages/notifications/src/components/push.ts` for the client, and `supabase/functions/send-push/` for the server.
- **Settings:** the EAS project ID in `apps/mobile/app.config.ts`, and Apple and Firebase keys in EAS. The function secret `EXPO_ACCESS_TOKEN` is optional. See [Turning on push](agents/session-facts.md#turning-on-push-needs-logan-not-done-yet).
- **Status:** Android test builds work. The Apple and Firebase keys for push aren't set, so there's no push. The list of notifications inside the app doesn't need this service.

## Content screening

After a member publishes or edits a post, or writes a comment, a screening provider can check the text for harmful content. If the provider flags the text, the app hides it and opens a case for a moderator.

- **Service:** not confirmed. The code calls OpenAI's moderation endpoint, and the adapter is the only file to change for another provider.
- **Data it receives:** the text of members' posts and comments, including those in private groups and those held for review. For an event, it's the title, description, and place. The app doesn't send private messages, photos, or the author's name.
- **Code:** `supabase/functions/screen-content/`.
- **Settings:** the function secret `KV_SCREENING_API_KEY`. See [Turning on screening](agents/session-facts.md#turning-on-screening-needs-logan-not-done-yet).
- **Status:** built, and off until the key is set. No provider covers Kouri-Vini, so screening adds to the word filter and to reports from members. It doesn't replace them.

## Link previews

When a member adds a link to a post, the `unfurl-link` function visits the page and reads its title, picture address, and site name.

- **Data exchanged:** the linked site sees a visit from the server, not from the member. The picture isn't copied, so each reader's device loads it from the linked site. That site can see the reader's IP address.
- **Code:** `supabase/functions/unfurl-link/`, and `unfurlLink` in `packages/content/src/index.ts`.
- **Settings:** the time, size, and redirect limits are in `kernel.config`, under `content.unfurl_*`. There are no secrets.
- **Status:** deployed on the development project. Without it, a post still publishes with its link, but without a preview.

The function refuses addresses on private networks, and checks again after each redirect. For the details and one known gap, see [Link previews](agents/functions.md#link-previews-unfurl-link).

## Jou Jòrdi

Jou Jòrdi is an outside publication. Its headlines fill the News tab. Each new article, in one language or both, becomes one post from Jou Jòrdi's page in the app.

- **Service:** 16 RSS feeds: each of the eight sections has one in Kouri-Vini and one in English. The app can also read an iCalendar feed of events, but Jou Jòrdi has none.
- **Data exchanged:** the app only reads. It keeps each article's headline, teaser, author, date, picture address, section, and link. It never stores the article's text. Reading an article opens Jou Jòrdi's live page: inside the app on phones (`apps/mobile/src/post/ArticlePage.tsx`), and in a new tab on the web. The page loads once, when a member opens it, and never before. We add no script or style of our own to the page and record nothing from it. The page may see that it was opened from an app. Links to other sites open in the phone's browser. If another site shows in the page anyway, the app goes back. Pictures aren't copied. Each reader's device loads them from the site that hosts them, and that site can see the reader's IP address.
- **Code:** `supabase/functions/sync-sources/` for the server, and `packages/sources/` and `packages/events/` for the client.
- **Settings:** the rows of `sources.feeds`, one for each feed, and `sources.sync_interval_minutes` and `sources.feed_backoff_max_minutes` in `kernel.config`. Each feed is read hourly, and less often while it fails. Addresses must start with `https://`.
- **Status:** built. The feeds are registered, and all of them are off. A person switches each one on. See [News feeds](runbook/news-feeds.md).

The first read of each feed adds its stories to the News tab without announcing them, so that members don't get a feed full of old news. The same holds for the first sync of events.

## Nouzòt catalog

The Nouzòt catalog, at nouzot.app, lists learning resources and organizations. It's a separate website with its own database. An import copies its entries into the app's library and directory.

- **Service:** a JSON export. The format is defined in this repository, and hasn't been checked against a real export yet.
- **Data exchanged:** the app only reads. As with articles, each reader's device loads pictures from the site that hosts them. A resource that is a YouTube video or playlist also plays in the app, in [YouTube's player](#youtube), and a Spotify podcast in [Spotify's](#spotify).
- **Code:** `supabase/functions/sync-sources/importer.ts` for the server, and `packages/library/` and `packages/actors/` for the client.
- **Settings:** `export_url` and `announce` in the source's row in `sources.sources`.
- **Status:** built, waiting for the export address. The import has no schedule. A person starts it with a SQL command. Until then, `scripts/db/import-library.mjs` loads the same data from `data/library/nouzot.json`.

For the export format and the command, see [Nouzòt import](agents/functions.md#nouzòt-import-k78-sync-sourcesimporterts).

## Spotify

A library resource that is a podcast on Spotify plays without leaving the app. Music on Spotify stays a link.

- **Service:** Spotify's [embedded player](https://developer.spotify.com/documentation/embeds). It's free, and needs no key and no account. Using it accepts Spotify's [Developer Terms](https://developer.spotify.com/terms) and [Widget Terms](https://developer.spotify.com/documentation/embeds/terms).
- **Data exchanged:** nothing until a member presses play. Then the member's device loads Spotify's player. Spotify gets the member's IP address, facts about the device, the app's address, the podcast and how the player is used. We send no name or account, and record nothing.
- **Code:** `packages/library/src/spotify.ts` says which links can play. `apps/mobile/src/library/PodcastPlayer.tsx` is the player on phones, and `PodcastPlayer.web.tsx` is the one on the web.
- **Settings:** none.
- **Status:** built, and not yet tried on a phone. Spotify gives only a preview of less than 30 seconds where a browser can't play protected sound, and developers have reported that in Android apps. Check on an Android phone that a whole episode plays ([Listen to a podcast](testing.md)). On the web, the member presses play once more in Spotify's player.

For a show, Spotify's player has the newest episode only. The app says so, and **Open on Spotify** has the others. Don't draw anything over the player or change its look.

## YouTube

Many of the library's resources are videos on YouTube. A member can play them without leaving the app.

- **Service:** YouTube's [IFrame Player API](https://developers.google.com/youtube/iframe_api_reference). It's free, and needs no key and no account.
- **Data exchanged:** nothing until a member presses play, apart from the picture, which comes from YouTube. Then the member's device loads YouTube's player, which gets the app's ID as the address it plays on (`https://app.nouzot.community`). YouTube requires that address, and refuses to play without it (error 153). In Expo Go, it's Expo Go's own ID. We send no name or account, and record nothing.
- **Code:** `packages/library/src/youtube.ts` says which links can play. `apps/mobile/src/library/VideoPlayer.tsx` is the player on phones, and `VideoPlayer.web.tsx` is the one on the web.
- **Settings:** none.
- **Status:** built. A video played on a real Android phone, in Expo Go, on Dec 29, 2026. The emulator can't show it, because YouTube plays nothing for a machine in a data center.

The owner of a video can keep it from playing outside YouTube. The app then says so, and **Open on YouTube** opens it there. A playlist skips such a video. To follow [YouTube's rules for players](https://developers.google.com/youtube/terms/required-minimum-functionality), don't draw anything over the player, make it smaller than 200 by 200 points, or let it play in the background.

## GitHub for feedback

Members and visitors can send a problem or an idea from the app. The `send-feedback` function files each one as an issue in this public repository, in the person's own words, with nothing that says who sent it. The app says that everyone can read it before the person sends.

If the text seems to identify someone who uses the app, the function refuses it and the person takes that part out. It looks for email addresses, phone numbers, @names, links to social profiles, the app's own codes and IDs, the sender's name, and the full names of other members. It can miss a first name or a description. For what it checks, see `supabase/functions/send-feedback/identity.ts`.

- **Service:** the GitHub API, through a GitHub App that can only read and write issues in that one repository.
- **Data it receives:** what the person wrote, the area of the app, a reference, the app version, and how many screenshots they sent. A problem report also includes the platform and the system version, and in a browser, the browser's name. It never includes a name, an email address, an account ID, or the phone's model. It doesn't say whether the sender is a member, but only members can send screenshots, so a screenshot count shows one.
- **Data that stays in Supabase:** the screenshots, whether the person allows a follow-up email, and a record of each item without its text. For a visitor, the record has a hashed device ID, a hashed IP address, and, for 90 days, a reply email address if they gave one.
- **Code:** `packages/feedback/` for the client. `supabase/functions/send-feedback/`, `supabase/functions/feedback-erase/`, and `supabase/functions/_shared/github.ts` for the server.
- **Settings:** the function secrets `KV_FEEDBACK_GITHUB_APP_ID`, `KV_FEEDBACK_GITHUB_INSTALLATION_ID`, `KV_FEEDBACK_GITHUB_PRIVATE_KEY`, `KV_FEEDBACK_PUBLIC_REPO`, and `KV_FEEDBACK_IP_SALT`. See [Turning on feedback](agents/session-facts.md#turning-on-feedback-needs-logan-not-done-yet).
- **Status:** built, not turned on.

When a member's account is erased, the `feedback-erase` function replaces the text of that member's issues, and then closes and locks them. GitHub keeps the earlier text in each issue's edit history, where everyone can still read it, so a person must delete the issue or those revisions. Feedback from visitors isn't tied to an account, so deleting an account doesn't erase it.

For how the flow works day to day, see the [feedback runbook](runbook/feedback.md).

## Calendars

A member can add one event at a time to their own calendar. The app never reads a calendar.

- **iPhone and Android:** the app opens the phone's own new-event screen, filled in with the event. iOS 16 asks for calendar access first.
- **Web:** the browser downloads an `.ics` file.
- **Expo Go:** the app opens a new event in Google Calendar on the web. This sends the event's details to Google.

The code is in `packages/events/src/components/addToCalendar.ts` and `packages/events/src/calendar.ts`. It has no settings.

## Photo backup

Supabase's daily backup leaves files out, so once a day the `photo-backup` function copies new photos to another company.

- **Service:** [Backblaze B2](https://www.backblaze.com/cloud-storage).
- **Data it receives:** profile, page, group, and post photos, each named with its owner's account ID and a random ID. Claim proof and feedback screenshots aren't sent.
- **How long:** a copy is deleted about 15 days after the app's own record of the photo is.
- **Code:** `supabase/functions/photo-backup/` and `supabase/migrations/0156_photo_backup.sql`.
- **Settings:** the function secrets `KV_BACKUP_B2_KEY_ID` and `KV_BACKUP_B2_KEY`. See [Photo backup](runbook/photo-backup.md#turn-it-on).
- **Status:** built, not turned on. No Backblaze account exists yet.

## Error reporting

When the phone app crashes or hits an error, it sends a report, so the operator hears of it without waiting for a member to write.

- **Service:** [Sentry](https://sentry.io/), in its US region.
- **Data it receives:** the error's name, message, and stack trace, the route pattern, the module, and an error code. With them go the app's version, facts about the phone (model, system version, free memory), and a random ID for the install, which counts how many phones an error reaches. The start and end of each use of the app are sent with the same ID, to work out how often a version crashes.
- **What the app doesn't add:** the addresses it opened, console text, screenshots, and the member's account. From an error's text it removes email addresses, tokens, keys, and IDs that match known patterns, and no other text.
- **What the app can't filter:** a crash of native code, or an app that stopped answering. Sentry's own native code reports those, with the system's text for the crash.
- **Code:** `apps/mobile/src/reporting.ts` and `apps/mobile/src/sentry.ts`. The scrubbing code is in `packages/kernel/src/report.ts`.
- **Settings:** `EXPO_PUBLIC_SENTRY_DSN` and `SENTRY_AUTH_TOKEN`, both in the EAS environments. The first turns reports on. The second lets the build upload the files that turn a stack trace back into the app's code. Without it, the build works and the traces stay hard to read. See [Error reporting](agents/session-facts.md#error-reporting).
- **Status:** on in the Android test builds. A build without `EXPO_PUBLIC_SENTRY_DSN` sends nothing.

The app also counts whether twelve things members come to do work, such as posting (`apps/mobile/src/stories.ts`). For each try Sentry gets the story, how it ended, a code for the reason, how long it took, the app's version, iOS or Android, and dev or prod. It gets no member, install ID, or text, and two tries can't be told to come from one phone (`safeMetric`). [SLO report](runbook/slo-report.md) says how they are read.

When a screen opens and asks the server for something, the app also sends a trace: how long the screen took to get its answers, and each request on the way (`apps/mobile/src/traces.ts`). Sentry gets the screen's pattern, such as `/post/[id]`, a word of ours for each request, such as `rpc get_post` or `other site`, the HTTP statuses, when it was, how long the app took to show its first screen, how many frames were slow, the app's version, iOS or Android, and dev or prod. It gets no address, member, install ID, phone model, or text (`safeTransaction`). Only a crash of native code can be matched to the screen that was open then: that report has the install ID and the trace's random ID. A request to one of our functions carries the trace's random ID, so the function's own trace joins it; no other request does. On dev every such opening is sent. Elsewhere it is one in ten, and never more than 100 for one use of the app. If that ever passes what Sentry's free plan includes, Sentry drops the rest and charges nothing.

The web app sends none of this: Sentry would add more than half to what a browser loads. The app has no other analytics.

## Health alerts

Every five minutes, the `health-watch` function reads the project's health checks and tells the operator when one starts to fail.

- **Service:** [ntfy](https://ntfy.sh/), for notifications on the operator's phone, and [Sentry](https://sentry.io/), for email, for noticing that the checks stopped running, and for charts of how often things work.
- **Data it receives:** the names of the failing checks, short codes, and counts. Sentry also gets daily totals, such as how many event reminders went out on time, and whether our own robots could sign in, load Home, block each other, post, comment, send a message, join a group, go to an event, and report a post. Most warnings and errors that server functions write to their logs go to Sentry too, with the function's name, what happened, codes, and counts, and without the IDs that such a line can hold. When a function breaks, Sentry gets the kind of error and the place in our code, but not its message. For each request of a function, Sentry gets how long it and each of its calls took, the HTTP statuses, and a word of ours for each call, such as `rpc claim_events` or `other site`, but no address. No member data: only numbers, words, and log fields on a fixed list can be sent.
- **Code:** `supabase/functions/health-watch/` and `supabase/functions/robot-check/`. The fixed lists are in `supabase/functions/_shared/sentry.ts` (numbers), `supabase/functions/_shared/log-report.ts` (log lines), `supabase/functions/_shared/crash.ts` (errors) and `supabase/functions/_shared/trace.ts` (times). Every function sends its log lines, errors and times. The [map](architecture/map.md) draws an arrow only from these two, whose job it is.
- **Settings:** the function secrets `KV_ENVIRONMENT`, `KV_NTFY_TOPIC`, `KV_NTFY_TOKEN`, and `KV_SENTRY_DSN`. See [Alerts](runbook/alerts.md#turning-alerts-on).
- **Status:** on for the dev project, with Sentry only. Each service is off until its secret is set.

## Share links

A link to a post, event, group, or profile starts with `https://links.nouzot.app`. The app offers Share on posts that anyone can read, which includes an event's post. The format is in `packages/kernel/src/links.ts`, and the `EXPO_PUBLIC_LINK_DOMAIN` setting can override the domain.

The site that answers those links isn't built, and `link-site/` is an empty placeholder. The app's configuration doesn't claim the domain yet either. Until both are done, shared links don't open the app from outside, so the app shows no Share button.

To turn sharing on, do the following:

1. Build the link site, point DNS for `links.nouzot.app` at it, and check that a link such as `https://links.nouzot.app/p/<post id>` opens a page.
2. In `apps/mobile/app.config.ts`, claim the domain for iOS (associated domains) and Android (app links).
3. In the same pull request, set `SHARE_LINKS_ON` to `true` in `packages/kernel/src/links.ts`, and change its test.
4. Make a new build. A build from before this change keeps Share hidden.

## Web hosting

The web app is a folder of static files that any static host can serve. `tools/release/prepare-web.js` prepares the files for GitHub Pages, Cloudflare Pages, or Netlify. No host is chosen yet. For the comparison, see [Free hosts for the web app](spikes/k103-web-hosting.md) and [ADR 0012](adr/0012-web-target.md).

## Development services

These services support the work on the code. They receive no member data.

| Service | Used for | Settings |
| --- | --- | --- |
| GitHub Actions | Checks on every pull request, and a nightly device test | `.github/workflows/` |
| Dependabot | Weekly dependency updates | `.github/dependabot.yml` |
| Gitleaks | Finding secrets in the Git history | `.gitleaks.toml` |
| Maestro | Device tests on an Android emulator | `.maestro/` |
| Linear | Planning. Bugs go to GitHub Issues | [Issue tracker rules](agents/issue-tracker.md) |

## Add an integration

To call a new outside service from the server, do the following:

1. Create a folder in `supabase/functions/` with `handler.ts`, `adapter.ts`, `index.ts`, and `handler_test.ts`. For the rules, see [Edge Functions](agents/functions.md).
2. Put every outside call in `adapter.ts`, and list the callers the function accepts in `handler.ts`.
3. Decide what the function does when its secret isn't set. It must do nothing, or answer that it isn't set up.
4. If the function runs on a schedule, record each run in `kernel.job_runs`, and add its health check in the same migration. See [the runbook](runbook/README.md).
5. Add the secret's name, never its value, to [Session facts](agents/session-facts.md).
6. Add the service to this document, and to the [privacy policy draft](legal/privacy-policy.md) if it receives member data.

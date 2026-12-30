# Architecture

This document explains how the Nouzòt app is put together: the client, its packages, the database, and the work that runs in the background. Read it before you make your first change.

For the whole app on one page, as diagrams and tables drawn from the code, see [Map of the app](architecture/map.md). For the technology and the code patterns behind each part, see [Technology and code patterns](patterns.md). For how a change reaches a hosted project, see [From a pull request to dev](deployment.md#from-a-pull-request-to-dev). For the outside services that the app uses, see [Integrations](integrations.md). For the terms used here, such as *actor* and *subject*, see [CONTEXT.md](../CONTEXT.md).

## Overview

These docs use the following terms:

- A *package* is client code in `packages/`.
- A *module* is a feature as a whole: its package and the Postgres schema of the same name.
- An *Edge Function* is server code that Supabase runs on request.

The system has three parts:

- **The app** (`apps/mobile/`) is one Expo project that builds for iOS, Android, and the web. Its screens are thin: they validate input, call a feature package, and navigate.
- **The feature packages** (`packages/`) hold the client code for each area, such as posts, groups, and messages.
- **The backend** (`supabase/`) is a Supabase project. Postgres holds the data and almost all of the rules. Edge Functions make the calls that need a secret or an outside service.

Three ideas explain most of the design:

- **The database makes the decisions.** Whether a member can see a post, or can send a message, is decided in Postgres. The client shows the answer. A client bug can't expose a private group, because the client never receives the data.
- **Packages sit in layers.** A package imports only from lower layers, so a change in one area has a known reach.
- **Modules announce changes as events.** Work that can wait, such as notifying someone, happens after the member's request finishes.

## The app

The app uses [Expo Router](https://docs.expo.dev/router/introduction/), so files under `apps/mobile/app/` are routes:

| Route folder | Who sees it | Contents |
| --- | --- | --- |
| `(gate)/` | Visitors, and accounts that haven't finished signing up | Language, sign-in, age, invite code, approval, community rules, profile, suggestions, and pending deletion |
| `(app)/` | Accounts that are through the gate | Every other screen. The `(app)/(tabs)/` folder holds the five tabs and Events, which opens from Home and Community |
| `feedback/` | Anyone, including visitors | Sending a problem or an idea to the team |

### The gate

An account moves through *access states* before it can use the app: `pending_age`, then `pending_invite` or `pending_approval` if the sign-up mode asks for one, then `pending_rules`, and then `active`. Three other states cover suspended accounts, accounts waiting for deletion, and people under 18:

<!-- Drawn from: sql identity.advance. Compared: 25143682 -->

```mermaid
stateDiagram-v2
  direction TB
  [*] --> pending_age: Signs in the first time
  pending_age --> pending_invite: 18 or over, by invite
  pending_age --> pending_approval: 18 or over, by approval
  pending_age --> pending_rules: 18 or over, open
  pending_age --> age_ineligible: Under 18
  pending_invite --> pending_rules: Enters a code
  pending_approval --> pending_rules: Admin approves
  pending_rules --> active: Accepts the rules
  active --> suspended: Is suspended
  suspended --> active: Suspension ends
  active --> deletion_pending: Asks to delete
  deletion_pending --> [*]: 14 days later, erased
```

A person can ask to delete the account from any state except `age_ineligible`, and canceling takes them back to the state they came from. The last admin can't ask. An account is also erased when no invite code follows within 7 days, when an admin turns the person down, or 30 days after the age check fails. Before the first step, the app asks for a language. After `active`, it offers the profile step and the suggestions step once each. `identity.advance` in the database makes every change of state, and refuses any other.

The server owns the state. A controller in `apps/mobile/src/gate/controller.ts` reads it and decides which screen to show, and both route layouts follow that decision.

A shared link that a visitor opens is remembered, and opens after they get through. When the community publishes new rules, members accept them before they continue. The controller reads the state again after each step, when the app returns to the front, after an admin publishes rules, and when the server refuses a call because of the account's state. A read that fails in the background leaves the member where they are.

If the stored session has run out and the app can't renew it because the phone is offline or the server is down, the app shows an error with a Retry button, and keeps the session and any draft.

### App code outside routes

Code that combines several packages, such as the home feed and the post composer, is in `apps/mobile/src/`. Four files there matter to every feature:

- `session.ts` creates the one database client from the build's settings.
- `stories.ts` hears each answer from that client and counts, for Sentry, whether what members come to do works.
- `traces.ts` times each screen that opens and the requests it makes, for Sentry.
- `storage.ts` stores the session: in the secure store on phones, and in `localStorage` on the web.

## Packages and layers

Each package is named `@kv/<name>` and has up to two entry points:

- `@kv/<name>` (`src/index.ts`) has the API calls, hooks, and types. It doesn't import React Native.
- `@kv/<name>/native` (`src/native.ts`) has the React Native components.

The following table lists every package. A package can import from lower layers only. `docs/architecture/layers.json` defines the layers and the exceptions.

| Layer | Package | What it owns |
| --- | --- | --- |
| 0 | `catalogs` | Interface text for each language, as JSON |
| 0 | `kernel` | The database client, the `Result` type, share links, error reports, and generated database types |
| 0 | `localization` | Looking up text, the interface language, and date formats |
| 0 | `ui` | The UI kit and design tokens |
| 1 | `identity` | Sign-in, the gate, community rules, invite codes, roles, and account deletion |
| 2 | `actors` | Member profiles, finding members by profession, pages, the directory, and page claims |
| 2 | `media` | Resizing, uploading, and linking to photos |
| 3 | `graph` | Follows, blocks, and mutes |
| 3 | `moderation` | Reports, the review queue, the action log, and the word filter |
| 3 | `feedback` | Problems and ideas sent to the team |
| 4 | `groups` | Groups, memberships, and join requests |
| 4 | `messaging` | Direct messages and group chats |
| 5 | `content` | Posts, comments, reactions, and link previews |
| 6 | `feed` | Timelines and sign-up suggestions |
| 6 | `events` | Events, RSVPs, and adding an event to a calendar |
| 6 | `library` | Learning resources |
| 7 | `sources` | News articles from outside feeds |
| 7 | `notifications` | The notification list, its settings, and push registration |

The apps are layer 8 and can import any package except `catalogs`, which only `localization` imports. Only the apps can import `feedback`, `feed`, `sources`, and `notifications`.

ESLint reports an import that breaks the layers, and a separate check finds import cycles. Both run in `npm run lint`. For the generated map, see [Layer map](architecture/layers.md).

### How a lower layer reaches a higher one

Sometimes a lower module needs to act on data that a higher module owns. For example, moderation hides posts, but `moderation` is below `content`. The code never imports upward. It uses one of these instead:

- **A registry row.** A registry is a table where higher modules list the functions that a lower module can call. `content` adds a `post` row to `moderation.subject_types` that names the functions to snapshot and hide a post, and moderation calls whatever is registered. See [ADR 0005](adr/0005-registries.md).
- **An event.** The lower module records that something happened, and other modules react later. See [Events and background work](#events-and-background-work).

## The database

Each feature module has its own Postgres schema with the same name as its package, such as `content` or `groups`. The `kernel` schema holds shared plumbing: configuration, events, and job records. The `ops` schema holds health checks and service measures.

Clients can't reach these schemas. The data API exposes one schema, `api`, which contains only views and functions. Members have no permission to write to a table directly.

Every module table has row-level security (RLS) on. RLS is a Postgres feature that decides which rows a member can read. Limits and time periods, such as the number of photos in a post, are rows in `kernel.config`. A migration sets each default, and an operator can change the live value with SQL, without a release.

### How a read works

A read takes one of two paths:

- **A view in `api`**, for simple lookups such as a profile. The view runs with the caller's permissions, so RLS filters the rows.
- **A function in `api`**, for everything that needs paging or joins, such as a timeline or a conversation. The function takes the caller's identity from the session and applies the rules itself.

Both paths use the same rule for posts. `content.visible_to` checks the reader's account, the post's state, its author, blocks and mutes, moderation, and group membership:

<!-- Drawn from: sql content.visible_to; sql identity.participation_problem; sql graph.hidden_between; sql groups.sees_past_block; sql graph.sees_past_block; sql graph.hides; sql groups.can_view; sql moderation.is_hidden. Compared: 52bc6235 -->

```mermaid
flowchart TD
  read(["A member opens a list"]) --> reader["Is the reader active, with<br/>the current rules accepted?"]
  reader -->|yes| state["Is the post published,<br/>or held and their own?"]
  state -->|yes| author["Is the author's<br/>account active?"]
  author -->|yes| block["Is there a block between<br/>them, or did the reader<br/>mute the author?"]
  block -->|no| hidden["Did moderation<br/>hide the post?"]
  block -->|yes| staff["Is the reader staff, and did<br/>only the author block?"]
  staff -->|yes| hidden
  hidden -->|no| group["Is it in no group, a public<br/>one, or one they're in?"]
  group -->|yes| shown(["The database returns it"])
```

Any other answer leaves the post out, and the app never learns that it exists. Staff here means moderators, admins, and the organizers of the post's group. Moderation is a moderator, an organizer, or automatic screening. Two rules aren't drawn: a post in a group that's no longer active is left out, and so are the posts of [robots](#robots). A block that the author made doesn't hide posts from moderators, admins, or the organizers of the post's group. Everything that shows posts to members applies this rule, almost always through the view `content.posts_visible`. See [ADR 0002](adr/0002-content-visible-to.md).

### Robots

A robot is one of three accounts of our own that try the app on a real server, so that we hear when signing in, loading Home, blocking, posting, commenting, messaging, joining a group, going to an event, or reporting stops working. They're listed in `identity.robots`, and only the server can add one, from an account that hasn't started to sign up. The `robot-check` function makes them on its first run, after someone turns it on for the project. It signs them in with one-time codes that it asks Supabase Auth for, and it refuses any account that isn't on the list. It keeps nothing that a robot reads. See [the runbook page](runbook/robot-check.md).

Nobody who isn't a robot meets one: not in a list, a search, a member count, a notice, the review queue, the action log, or the weekly report. Moderators and admins are no exception. The rule is `actors.hidden_robot`, which the functions that check blocks ask too, so a read that respects blocks also leaves robots out. The robots' group has its own check, `groups.hidden_from`. A case about a robot is marked when it opens (`moderation.cases.robot`), so it stays out of sight after the robots are deleted. The robot that keeps the group decides the cases in it. No person can close a case about a robot outside the group, such as one about its profile, so the robots only report posts in the group.

Between a robot and a member, the rule works like a block in both directions, except that a robot sees members' posts, as anyone does on Home. A robot can't join or make another group, go to a member's event, report a member, or claim a page. It could comment on or like a member's post, but nobody would see that or have it counted. The goals for background work do count robots' posts and events, because the same work handles them.

To replace the robots, delete all three accounts, and the next run makes new ones. The old group stays hidden.

`supabase/tests/182_robots_out_of_sight.test.sql` calls every read that a member can make. When you add one, add it there too.

### How a write works

Every database write from the app is a call to a function in `api`. In the client library, that call is named `rpc`. The following diagram shows a member creating a post:

<!-- Drawn from: sql api.create_post; sql content.create_post. Compared: b429bc34 -->

```mermaid
sequenceDiagram
  participant S as Composer screen
  participant C as @kv/content
  participant A as api.create_post
  participant M as content.create_post
  participant G as moderation.admit
  participant K as kernel.emit

  S->>C: createPost(client, post)
  C->>A: rpc("create_post")
  A->>M: caller's account, from the session
  M->>G: May this account post this text?
  G-->>M: allow, hold, or reject
  M->>M: Insert the post
  M->>K: Record a post.published event
  M-->>C: Post ID and state
  C-->>S: Result
```

1. The function in `api` reads the caller from the session. It never lets the client say who the caller is.
2. The module function calls `moderation.admit`, which checks that the account is active, has accepted the current rules, isn't suspended, and is within its rate limit. It also checks the text against the word filter. The note on a report isn't checked, because it may quote what was said. The answer is `allow`, `hold`, or `reject`. Posts, comments, and events from an account with a recent warning or suspension are always held. A held post is saved, but other members don't see it until it's released. The author sees it, and so do moderators when it reaches the review queue. See [ADR 0003](adr/0003-moderation-admit.md).
3. The module checks its own rules, and then saves the row.
4. In the same transaction, `kernel.emit` records an event. If the write fails, there's no event.

Some writes skip `moderation.admit` on purpose: sign-up steps, a member's own settings, a few admin-only settings, and actions that must work while a member is suspended, such as blocking, muting, or unfollowing someone, leaving a group or a group chat, deleting their own post or comment, or deleting the account. Each exception and its reason is in `supabase/invariant_exemptions.sql`. A database test fails if a function that members can call skips the check and isn't listed there. The test doesn't cover functions that only the server can call.

### Errors

Client calls return a `Result` instead of throwing: either a value, or a short code such as `rate_limited`. A database function refuses with `raise exception 'kv:<code>'`, and the client turns it into that code. The text that a member sees comes from the catalog entry `errors.<code>`. The mapping is in `packages/kernel/src/result.ts`. The app can also hear the code of every failed call through the client's `onFailure` option; `apps/mobile/src/gate/refusals.ts` uses it.

### Requests from screens

A response can arrive after a screen closes, or after another account signs in. Hooks make requests through `useRequestGate` in `@kv/kernel`, which drops results that no longer apply. For the patterns and how to test them, see [Requests that finish late](testing.md#requests-that-finish-late).

A change on one screen can matter to a list that's still open under it. `apps/mobile/src/changes.ts` tells open lists whom the member just blocked or muted, and what they liked, so the lists don't wait for a refresh. It only leaves out what the database would leave out of the next read, and it's forgotten at sign-out. Who sees what is still decided in the database.

### Weak connections

Every request has a time limit: 30 seconds, or 2 minutes for a photo. A request that runs out of time ends with the code `timeout`, like any other failure, and the member can try again. The limits are in `packages/kernel/src/timeLimit.ts`. The live connection has none.

When an answer doesn't come, the app can't know whether the database did the work. So a call that adds something (a post, comment, message, event, or group) carries a key that the form makes with `useSendKey` from `@kv/kernel/native`. Sending the same content again sends the same key, and the database answers with the first result instead of adding a second copy. Different content gets a new key. A refusal of the first try settles its key. After a lost answer, the key stays until the database answers for it, because a refusal such as an expired sign-in can come before the database looks at the key. The post composer keeps the key with its saved draft, so this also holds after the app closes. The database side is `kernel.first_result`, in `supabase/migrations/0150_repeat_sends_once.sql`.

Four calls take no key: starting a group chat, making invite codes, publishing the community rules, and taking a moderation action. They get the 2-minute limit. A database without migration `0150` refuses a call with a key as unknown, before anything runs. The app then sends the call again without the key, so sending works as it did before the migration, and a repeat is stored twice.

Cancel works while a form is sending. It closes the form but doesn't call the request back. If a post's photos are still uploading, nothing is posted and the draft is kept. If the post or event is made, Home says so. If no answer comes, Home says that it may be up. A new group shows in the groups list.

## Events and background work

An event is a row in `kernel.domain_events` with a type, such as `comment.created`, and IDs. It never contains text that a member wrote.

<!-- Drawn from: sql kernel.dispatch_tick; ts supabase/functions/dispatch-events/handler.ts ROUTES. Compared: c95a3b0c -->

```mermaid
flowchart LR
  write["A write"] -->|same transaction| events["kernel.domain_events"]
  cron["pg_cron<br/>each minute"] --> dispatch["dispatch-events"]
  events --> dispatch
  dispatch -->|every event| inbox["Notification inbox"]
  dispatch -->|posts and comments| screen["screen-content"]
  dispatch -->|when someone may need a push| push["send-push"]
```

The `dispatch-events` function delivers each event at least once, so everything that handles an event must be safe to run twice. A failed delivery is retried with longer and longer waits, and after eight attempts it's set aside for a person to check. Delivered events are deleted after 90 days. See [ADR 0004](adr/0004-domain-events-outbox.md).

### Edge Functions

Edge Functions are in `supabase/functions/`. They exist only for work that needs a secret or an outside call, and they hold no rules: each one calls functions in `api` to read and write.

| Function | What it does | When it runs |
| --- | --- | --- |
| `apple-token` | Stores the token that lets the app end a Sign in with Apple link | After Sign in with Apple on an iPhone |
| `delete-account` | Erases accounts whose waiting period is over | Daily |
| `dispatch-events` | Delivers events | Each minute |
| `feedback-erase` | Replaces the text of a deleted account's feedback issues, and closes them | Twice a day |
| `health` | Tells an outside check whether the project works | On request |
| `health-watch` | Reads the health checks, and sends an alert when one fails | Every 5 minutes |
| `media-cleanup` | Deletes unused uploads | Daily |
| `photo-backup` | Copies photos to a second company, and puts lost ones back | Daily |
| `ping` | Answers with the time, to test a deployment | On request |
| `robot-check` | Signs in as our robots, loads Home, checks that a block works, and once a day posts, comments, messages, joins, goes to an event and reports | Every 15 minutes, once turned on |
| `screen-content` | Sends a post or comment to a screening provider | After an event, and every 15 minutes for anything missed |
| `send-feedback` | Files feedback as a public issue in this repository, unless its text identifies someone | When a person sends feedback |
| `send-push` | Sends push notifications | After an event, and each minute for anything missed |
| `sync-sources` | Reads outside feeds and exports | When a source is due, or on request |
| `unfurl-link` | Reads the title and picture of a linked page | When a member adds a link to a post |

Each function lists the kinds of caller it accepts: a scheduled job, the server, a member, or a visitor. The function checks the caller itself before it does anything else. For the file layout and the rules, see [Edge Functions](agents/functions.md).

### Scheduled jobs

The migrations schedule every job with `pg_cron`. Some jobs run SQL only, such as ending suspensions and sending event reminders. Others call an Edge Function. Jobs that call a function do nothing until the project has two secrets in Supabase Vault, its encrypted store, so a new or local database stays quiet. For each job, its schedule, and what stops when it fails, see [Cron job failure](runbook/job-failure.md). For the job that starts source syncs, see [Sync or import failure](runbook/sync-failure.md).

## Live messages

Each member's app listens on one private Realtime channel, `inbox:<account ID>`. When someone sends the member a message, the database broadcasts the message's IDs and time on that channel, never its text. The app then fetches the message through `api`, where the usual rules apply:

<!-- Drawn from: sql api.send; sql messaging.send; sql messaging.channel_events; sql messaging.broadcast_message; sql messaging.may_join; sql api.list_messages; sql messaging.visible_to; ts packages/messaging/src/index.ts join; ts packages/messaging/src/index.ts watchConversation. Compared: 8ae7b966 -->

```mermaid
sequenceDiagram
  participant S as Sender's app
  participant D as Database
  participant L as Realtime
  participant R as Recipient's app

  R->>L: Join inbox:(own account ID)
  L->>D: May this account join?
  D-->>L: Yes, its own inbox only
  S->>D: api.send, with the text
  D->>D: moderation.admit, then save
  D->>L: message.sent: IDs and time
  L-->>R: message.sent: IDs and time
  R->>D: api.list_messages
  D-->>R: The text, if they may see it
```

A database policy lets members join only their own channel. The database decides for each person in the conversation when the message is sent: someone who left, or who has a block with the sender, gets no broadcast. A held message isn't broadcast. A broadcast can be lost while the connection is down, so the app also fetches what's new each time it joins.

## Photos

In the app, only the `media` package uses Storage. On the server, `media-cleanup` and `delete-account` delete files, and `photo-backup`, once it's turned on, keeps a copy of profile, page, group, and post photos outside Supabase (see [Photo backup](runbook/photo-backup.md)). The following diagram shows a photo from the phone to its end:

<!-- Drawn from: ts packages/media/src/index.ts uploadPhoto; sql media.register_media; sql media.orphans; sql media.unregistered_uploads. Compared: 4abc121f -->

```mermaid
flowchart TD
  pick["A member picks a photo"] --> prepare["The app makes it smaller<br/>and removes its location"]
  prepare --> upload["The app uploads it<br/>to its bucket"]
  upload --> register["api.register_media<br/>checks the files and lists it"]
  register --> attach["A post, profile, page,<br/>group, claim, or feedback<br/>item keeps its ID"]
  attach --> open["People open it,<br/>as its bucket allows"]
  upload -.->|not listed| cleanup["media-cleanup deletes it,<br/>once it's a day old"]
  register -.->|never used| cleanup
  attach -.->|not used now| cleanup
```

Before an upload, the app resizes the photo on the device, saves it as a JPEG, and removes the metadata, which includes location. The app then registers the photo with the database, and other packages keep only the photo's ID.

The app stores profile, page, group, and post photos in two sizes, 240 and 1080 pixels on the longer side, because no screen shows a larger one. It stores claim proof and feedback screenshots once, at up to 2048 pixels.

There are four storage buckets:

| Bucket | Contents | Who can read it in the app |
| --- | --- | --- |
| `media` | Profile, page, and group photos | Anyone who has the address, even outside the app |
| `posts` | Photos in posts | Members who can see the post, and the people who can open a moderation case that names the photo, through links that expire after 15 minutes |
| `claims` | Proof sent with a page claim | The member who sent it, moderators, and admins |
| `feedback` | Screenshots sent with feedback | The member who sent them |

The database lists a photo's address to the member who uploaded it and to people who can see the profile, group, or post that shows the photo, or open a moderation case that names it.

A link to a post's photo that was opened before the post was hidden works until it expires. The project owner opens feedback screenshots with a script that makes short-lived links. Anyone who holds the project's service role key can read every bucket.

## Languages

Interface text is in `packages/catalogs/`, one JSON file for each of English, French, Kouri-Vini, and Spanish. English is the source. A key in another language appears only if `checked.json` lists it as approved. Otherwise, the app shows the English text with a marker. The other catalogs are empty until a qualified speaker supplies text.

Posts and events carry their own language tag, which is separate from the interface language. The app never translates what members write.

## Platform differences

The web app is the same code as the phone apps, exported as a single page. The following features work differently in each place:

| Feature | iOS and Android | Web | Expo Go |
| --- | --- | --- | --- |
| Push notifications | Yes | No, only the list in the app | No |
| Add to calendar | Opens the phone's calendar | Downloads an `.ics` file | Opens Google Calendar in the browser |
| Sign in with Apple | Apple's own sheet on iOS, a browser window on Android | Redirects to Apple | A browser window |
| Age signal from the app store | Yes, if the person shares it | No | No |
| Session storage | Secure store | `localStorage` | Secure store |

The app must keep working in Expo Go, and a test checks that every native module is one that Expo Go includes, apart from a short list of exceptions. For more information, see [What Expo Go can't do](setup/local.md#what-expo-go-cant-do).

## Where to make a change

| To change this | Start here |
| --- | --- |
| A screen | `apps/mobile/app/` for the route, and then the component it renders in `apps/mobile/src/` or a package |
| How something looks | `packages/ui/`, and the [design rules](design/README.md) |
| Interface text | `packages/catalogs/en.json` |
| Who can see or do something | The module's functions, in a new file in `supabase/migrations/` |
| The default for a limit or a time period | The `kernel.config` row, in a new migration |
| A call to an outside service | `supabase/functions/<name>/adapter.ts` |

Never edit a migration that's already on `main`. Add a new one with the next number. For the conventions, see [SQL conventions](agents/sql.md).

## What's next

- See the technology and the code patterns, drawn part by part, in [Technology and code patterns](patterns.md).
- Learn what each outside service does in [Integrations](integrations.md).
- Learn what's stored and who can see it in [Data and security](data-and-security.md).
- Run the app and make a first change with [Getting started](getting-started.md).
- Read why things are the way they are in the [design decisions](adr).

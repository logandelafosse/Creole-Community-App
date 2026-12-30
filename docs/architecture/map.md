# Map of the app

Drawn from the code by `npm run map`. Don't edit it: a test fails when it doesn't match. What each part is for comes from [Architecture](../architecture.md) and `map.json` in this folder.

## The whole app

```mermaid
flowchart TB
  people(["Members, moderators and visitors"]) --> app
  subgraph client["On the phone or in the browser"]
    app["The app: screens"] --> packages["18 packages"]
  end
  subgraph supabase["Supabase"]
    api["api: the only schema the app can reach"]
    modules[("actors, content, events, feed, feedback, graph, groups, identity, library, media, messaging, moderation, notifications, sources")]
    shared[("kernel: settings, events, job records<br/>ops: health checks, service goals")]
    photos[["Photo storage: claims, feedback, media, posts"]]
    auth["Sign-in and live updates"]
    functions["15 Edge Functions"]
    jobs{{"19 timed jobs"}}
  end
  outside["<b>Services that functions use</b><br/>Apple sign-in<br/>Content screening<br/>Expo<br/>GitHub<br/>Health alerts<br/>Jou Jòrdi<br/>Link previews<br/>Nouzòt catalog<br/>Photo backup"]
  appside["<b>Services that the app uses</b><br/>App store age signals<br/>Apple sign-in<br/>Calendars<br/>Email<br/>Error reporting<br/>Expo<br/>Google sign-in<br/>Jou Jòrdi<br/>Link previews<br/>Nouzòt catalog<br/>Share links<br/>Spotify<br/>YouTube"]
  packages -->|reads and writes| api
  packages -->|photos| photos
  packages --> auth
  packages -->|calls 3| functions
  client --> appside
  api --> modules
  modules --> shared
  jobs -->|housekeeping in SQL| modules
  jobs -->|on time| functions
  functions -->|through api| api
  functions --> photos
  functions --> outside
```

## The packages

An arrow means "imports". Every feature also builds on the foundation: one arrow stands for all of those. Arrows that follow from others are left out. The table has them all, and [Layer map](layers.md) has the rule.

```mermaid
flowchart BT
  subgraph features["Features"]
    p_actors["actors"]
    p_content["content"]
    p_events["events"]
    p_feed["feed"]
    p_feedback["feedback"]
    p_graph["graph"]
    p_groups["groups"]
    p_identity["identity"]
    p_library["library"]
    p_media["media"]
    p_messaging["messaging"]
    p_moderation["moderation"]
    p_notifications["notifications"]
    p_sources["sources"]
    p_events --> p_content
    p_feed --> p_content
    p_feed --> p_groups
    p_feedback --> p_media
    p_moderation --> p_identity
    p_notifications --> p_actors
    p_notifications --> p_content
    p_sources --> p_content
  end
  subgraph foundation["Foundation: layer 0"]
    p_catalogs["catalogs"]
    p_kernel["kernel"]
    p_localization["localization"]
    p_ui["ui"]
    p_localization --> p_catalogs
    p_ui --> p_localization
  end
  features --> foundation
```

| Layer | Package | What it owns | Imports |
| --- | --- | --- | --- |
| 0 | `catalogs` | Interface text for each language, as JSON | Nothing |
| 0 | `kernel` | The database client, the `Result` type, share links, error reports, and generated database types | Nothing |
| 0 | `localization` | Looking up text, the interface language, and date formats | `catalogs` |
| 0 | `ui` | The UI kit and design tokens | `localization` |
| 1 | `identity` | Sign-in, the gate, community rules, invite codes, roles, and account deletion | `kernel`, `localization`, `ui` |
| 2 | `actors` | Member profiles, finding members by profession, pages, the directory, and page claims | `kernel`, `localization`, `ui` |
| 2 | `media` | Resizing, uploading, and linking to photos | `kernel` |
| 3 | `feedback` | Problems and ideas sent to the team | `kernel`, `localization`, `media`, `ui` |
| 3 | `graph` | Follows, blocks, and mutes | `kernel`, `localization`, `ui` |
| 3 | `moderation` | Reports, the review queue, the action log, and the word filter | `identity`, `kernel`, `localization`, `ui` |
| 4 | `groups` | Groups, memberships, and join requests | `kernel`, `localization`, `ui` |
| 4 | `messaging` | Direct messages and group chats | `kernel`, `localization`, `ui` |
| 5 | `content` | Posts, comments, reactions, and link previews | `kernel`, `localization`, `ui` |
| 6 | `events` | Events, RSVPs, and adding an event to a calendar | `content`, `kernel`, `localization`, `ui` |
| 6 | `feed` | Timelines and sign-up suggestions | `content`, `groups`, `kernel` |
| 6 | `library` | Learning resources | `kernel`, `localization`, `ui` |
| 7 | `notifications` | The notification list, its settings, and push registration | `actors`, `content`, `kernel`, `localization`, `ui` |
| 7 | `sources` | News articles from outside feeds | `content`, `kernel`, `localization`, `ui` |

## Work in the background

Timed jobs start most Edge Functions, and the app calls some. Nothing here calls `health` or `ping`, so the diagram has no place for it.

```mermaid
flowchart LR
  j_kv_delete_account{{"kv-delete-account<br/>daily at 09:00 UTC"}}
  j_kv_dispatch_events{{"kv-dispatch-events<br/>each minute"}}
  j_kv_feedback_erase{{"kv-feedback-erase<br/>daily at 09:10 and 21:10 UTC"}}
  j_kv_health_watch{{"kv-health-watch<br/>every 5 minutes"}}
  j_kv_media_cleanup{{"kv-media-cleanup<br/>daily at 09:30 UTC"}}
  j_kv_photo_backup{{"kv-photo-backup<br/>daily at 10:00 UTC"}}
  j_kv_robot_check{{"kv-robot-check<br/>`3-58/5 * * * *`"}}
  j_kv_screening_sweep{{"kv-screening-sweep<br/>every 15 minutes"}}
  j_kv_send_push{{"kv-send-push<br/>each minute"}}
  j_kv_sources_sync{{"kv-sources-sync<br/>each minute"}}
  o_sources_start_import[/"sources.start_import"/]
  f_apple_token["apple-token"]
  f_delete_account["delete-account"]
  f_dispatch_events["dispatch-events"]
  f_feedback_erase["feedback-erase"]
  f_health_watch["health-watch"]
  f_media_cleanup["media-cleanup"]
  f_photo_backup["photo-backup"]
  f_robot_check["robot-check"]
  f_screen_content["screen-content"]
  f_send_feedback["send-feedback"]
  f_send_push["send-push"]
  f_sync_sources["sync-sources"]
  f_unfurl_link["unfurl-link"]
  s_Apple_sign_in(["Apple sign-in"])
  s_Expo(["Expo"])
  s_Content_screening(["Content screening"])
  s_Link_previews(["Link previews"])
  s_Jou_J_rdi(["Jou Jòrdi"])
  s_Nouz_t_catalog(["Nouzòt catalog"])
  s_GitHub(["GitHub"])
  s_Health_alerts(["Health alerts"])
  s_Photo_backup(["Photo backup"])
  app(["The app"])
  j_kv_delete_account --> f_delete_account
  j_kv_dispatch_events --> f_dispatch_events
  j_kv_feedback_erase --> f_feedback_erase
  j_kv_health_watch --> f_health_watch
  j_kv_media_cleanup --> f_media_cleanup
  j_kv_photo_backup --> f_photo_backup
  j_kv_robot_check --> f_robot_check
  j_kv_screening_sweep --> f_screen_content
  j_kv_send_push --> f_send_push
  j_kv_sources_sync --> f_sync_sources
  o_sources_start_import --> f_sync_sources
  app --> f_apple_token
  app --> f_send_feedback
  app --> f_unfurl_link
  f_dispatch_events --> f_screen_content
  f_dispatch_events --> f_send_push
  f_apple_token --> s_Apple_sign_in
  f_delete_account --> s_Apple_sign_in
  f_send_push --> s_Expo
  f_screen_content --> s_Content_screening
  f_unfurl_link --> s_Link_previews
  f_sync_sources --> s_Jou_J_rdi
  f_sync_sources --> s_Nouz_t_catalog
  f_feedback_erase --> s_GitHub
  f_send_feedback --> s_GitHub
  f_health_watch --> s_Health_alerts
  f_robot_check --> s_Health_alerts
  f_photo_backup --> s_Photo_backup
```

| Edge Function | What it does | Who may call it | Outside services |
| --- | --- | --- | --- |
| `apple-token` | Stores the token that lets the app end a Sign in with Apple link | a signed-in person | Apple sign-in |
| `delete-account` | Erases accounts whose waiting period is over | a timed job, the server | Apple sign-in |
| `dispatch-events` | Delivers events | a timed job, the server | None |
| `feedback-erase` | Replaces the text of a deleted account's feedback issues, and closes them | a timed job, the server | GitHub |
| `health` | Tells an outside check whether the project works | anyone | None |
| `health-watch` | Reads the health checks, and sends an alert when one fails | a timed job, the server | Health alerts |
| `media-cleanup` | Deletes unused uploads | a timed job, the server | None |
| `photo-backup` | Copies photos to a second company, and puts lost ones back | a timed job, the server | Photo backup |
| `ping` | Answers with the time, to test a deployment | the server | None |
| `robot-check` | Signs in as our robots, loads Home, checks that a block works, and once a day posts, comments, messages, joins, goes to an event and reports | a timed job, the server | Health alerts |
| `screen-content` | Sends a post or comment to a screening provider | the server, a timed job | Content screening |
| `send-feedback` | Files feedback as a public issue in this repository, unless its text identifies someone | a signed-in person, anyone | GitHub |
| `send-push` | Sends push notifications | the server, a timed job | Expo |
| `sync-sources` | Reads outside feeds and exports | a timed job, the server | Jou Jòrdi, Nouzòt catalog |
| `unfurl-link` | Reads the title and picture of a linked page | a signed-in person | Link previews |

| Timed job | When | What it does | Runs |
| --- | --- | --- | --- |
| `kv-delete-account` | daily at 09:00 UTC | Erases accounts whose waiting period is over | `delete-account` |
| `kv-dispatch-events` | each minute | Delivers what happened to notifications, screening and pushes | `dispatch-events` |
| `kv-events-reminders` | each minute | Reminds people of events that start soon | `events.scan_reminders` in the database |
| `kv-feedback-erase` | daily at 09:10 and 21:10 UTC | Erases a deleted account's feedback from its public issues | `feedback-erase` |
| `kv-feedback-prune` | daily at 09:20 UTC | Deletes feedback details that are past their time | `feedback.prune_tick` in the database |
| `kv-health-watch` | every 5 minutes | Reads the health checks, and raises an alert when one fails | `health-watch` |
| `kv-identity-cleanup-pending` | daily at 09:15 UTC | Removes sign-ups that nobody finished | `identity.cleanup_pending` in the database |
| `kv-media-cleanup` | daily at 09:30 UTC | Deletes uploads that nothing uses | `media-cleanup` |
| `kv-moderation-end-suspensions` | every 5 minutes | Lets members back in when their suspension is over | `moderation.end_suspensions` in the database |
| `kv-moderation-expire-evidence` | daily at 09:45 UTC | Deletes the copies in old reports | `moderation.expire_evidence` in the database |
| `kv-moderation-prune-rate-counters` | daily at 09:30 UTC | Deletes old counts of who did how much | `moderation.prune_rate_counters` in the database |
| `kv-notifications-prune` | daily at 07:50 UTC | Deletes old notifications | `notifications.prune_tick` in the database |
| `kv-ops-prune` | daily at 07:40 UTC | Deletes old job records, daily figures and delivered events | `ops.prune_tick` in the database |
| `kv-ops-sli-daily` | daily at 07:10 UTC | Works out yesterday's service figures | `ops.sli_daily_tick` in the database |
| `kv-photo-backup` | daily at 10:00 UTC | Copies new photos to a second company | `photo-backup` |
| `kv-robot-check` | `3-58/5 * * * *` | Has our robots do what members do, when a try is due: sign in, load Home, block, and once a day post, comment, message, join, go to an event and report | `robot-check` |
| `kv-screening-sweep` | every 15 minutes | Screens posts and comments that were missed | `screen-content` |
| `kv-send-push` | each minute | Sends pushes that were missed | `send-push` |
| `kv-sources-sync` | each minute | Starts the outside feeds that are due | `sync-sources` |

10 jobs call an Edge Function, and 9 stay in the database.
`sources.start_import` in the database also calls `sync-sources`: an operator runs it to import a catalog.

## The database and photos

- **`api`**: the only schema the app can reach. [Who can see and do what](../security/access-rules.md) lists everything in it.
- **A schema for each module**: `actors`, `content`, `events`, `feed`, `feedback`, `graph`, `groups`, `identity`, `library`, `media`, `messaging`, `moderation`, `notifications`, `sources`.
- **`kernel` and `ops`**: settings, events and job records, and health checks and service goals.
- **Photo bucket `claims`**: private, opened only through the rules.
- **Photo bucket `feedback`**: private, opened only through the rules.
- **Photo bucket `media`**: anyone who has a photo's address can open it.
- **Photo bucket `posts`**: private, opened only through the rules.

## Outside services

A test notices a new address in the code. It does not notice a new npm package that calls a service, or an address put together from a setting or a variable: `map.json` has to name those. For what each service receives and whether it is on, see [Integrations](../integrations.md).

| Service | What for | Used by |
| --- | --- | --- |
| [Email](../integrations.md#email-for-sign-in-codes) | Sign-in codes | `packages/identity` |
| [Google sign-in](../integrations.md#google-sign-in) | Signing in | `packages/identity` |
| [Apple sign-in](../integrations.md#apple-sign-in) | Signing in, and ending the link when an account is deleted | `apple-token`, `delete-account`, `apps/mobile`, `packages/identity` |
| [App store age signals](../integrations.md#app-store-age-signals) | Checking that a person is an adult | `packages/identity` |
| [Expo](../integrations.md#expo) | Builds and push notifications | `send-push`, `apps/mobile`, `packages/notifications` |
| [Content screening](../integrations.md#content-screening) | Checking posts and comments for harmful text | `screen-content` |
| [Link previews](../integrations.md#link-previews) | Showing the title and picture of a link | `unfurl-link`, `packages/content` |
| [Jou Jòrdi](../integrations.md#jou-jòrdi) | News articles and events | `sync-sources`, `packages/sources` |
| [Nouzòt catalog](../integrations.md#nouzòt-catalog) | Learning resources and directory pages | `sync-sources`, `packages/library` |
| [Spotify](../integrations.md#spotify) | Playing the library's podcasts in the app | `apps/mobile` |
| [YouTube](../integrations.md#youtube) | Playing the library's videos in the app | `apps/mobile` |
| [GitHub](../integrations.md#github-for-feedback) | Receiving feedback from the app | `feedback-erase`, `send-feedback` |
| [Calendars](../integrations.md#calendars) | Adding an event to a calendar | `apps/mobile`, `packages/events` |
| [Health alerts](../integrations.md#health-alerts) | Telling the operator that something stopped | `health-watch`, `robot-check` |
| [Photo backup](../integrations.md#photo-backup) | Keeping a second copy of photos | `photo-backup` |
| [Error reporting](../integrations.md#error-reporting) | Reporting crashes and errors of the phone app | `apps/mobile` |
| [Share links](../integrations.md#share-links) | Opening a shared post in the app | `packages/kernel` |

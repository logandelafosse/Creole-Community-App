# Arc 7 handover

Written by the Arc 7 coordinator. Read with `AGENTS.md` and Arc 8's issues. Named agents were not loaded in that session; general-purpose agents followed `.claude/agents/*.md`.

## Merged

- K73 #120; K75 #122; K76 #123; K77 #124; K78 #130; K79 #128; K80 #127 #129 #131; K81 #132 #134 #137; K82 #125 #126; K83 #133 #136; K84 #139; K85 #138 #140; K86 #135. Flaky `ChatThread` test fixed in #121.
- K74 (source feeds) uses the milestones.md defaults, no PR: RSS for Jou Jòrdi with categories as sections, a Nouzòt export import on demand. joujordi.org and the Nouzòt export could not be read from the build container, so parsers run on synthetic fixtures.
- Exit criteria: met in code and tests. Not proven live: the sync cron and feeds need hosted Supabase and real URLs; "add to the phone calendar" opens Google Calendar (Android, iOS) or downloads `.ics` (web), see the expo-calendar question below.

## Open or deferred

- K75/K86 sources: `feed_url` is not https-only (events_url is); the first events sync announces every upcoming event; cancelled or removed imported events are not cancelled through K85; RRULE events are skipped as `repeating`; DURATION, VTIMEZONE and Windows TZIDs are not read. K75 minors: tick claim tests, `last_error` on RPC failure, redirect and charset checks.
- K77/K78 library: resources can't be reported directly; removing an announcing post leaves the resource listed; import runs on demand only (no cron), export format is ours.
- K80/K81 pages: no page photo; `upsert_organization` overwrites a manager's edits until the page is claimed; the claims queue is reachable only from a notification; no claim push; no concurrent-decision lock test. K87 should extend `moderation.actions` (0049 created it minimal, with `log_action`).
- K83–K85 events: one shared paging hook for lists; list rows don't show the zone; Going taps are dropped while one saves; list counts go stale; events ending on a later day, posting as a page, creating from a group, a date picker, DST gap/overlap times, and Cancel disabled while busy are not done. Edit screen lacks the online/in person switch and the held-for-review result; a change released from review is not announced; feed cards keep old or cancelled titles; event pushes wait for the cron tick.
- Code: `useOpenLink` is duplicated; cache the Jest transform in CI (cold Babel cache caused the flake).

## Decisions

- Placeholders in `kernel.config`: `sources.subscribe_url` null, default content language `lou`, Jou Jòrdi `feed_url`, `events_url` (example.com, America/Chicago), sync interval 30 min, Nouzòt `export_url`, `nouzot.announce` false, `events.default_length_minutes` 120 (client mirrors it), `events.reminder_lead_minutes` 60, `claim_max_photos` 4, `moderation.limit_claim_{new,standard,low}` 3/5/1 per day.
- `cancel_event` has no `groups.can_post` check on purpose (an organizer can always cancel). `notifications.deliver` re-checks a reminder before sending. Claim types survive blocks and mutes in `list_notifications`. Admit kind `claim_decision` added (0049 redefines `moderation.admit`).
- cron job `kv-events-reminders` runs every minute (0051).
- Edit form types are `EditDraft`/`EditDraftErrors`; the create form owns `EventDraft`.

## Waiting on a person

- Decide: expo-calendar (new native package) for the phone's own calendar sheet; meanwhile the Google Calendar link sends event details to Google. Whether the first events sync should announce every upcoming event.
- Real Jou Jòrdi feed and events URLs and the Nouzòt export URL; confirm the K74 [verify] formats.
- Review: migrations 0042–0051, the `kv-events-reminders` cron job, the claim limit placeholders.
- Still open from Arc 6: push keys and EAS, Spanish rule and `es.json`, the new header and language grid, message preview, `ensure_realtime_policy` hosted call.
- Still open from Arc 5: K63 link domain, hosted Supabase/Expo/Sentry, branch protection, LICENSE, K40 limits, K49 screening provider.

## Next

- Arc 8 starts with K87 (moderation actions, log, sanctions): tech-specs.md §4.7 moderation (line 473). Extend the minimal `moderation.actions` table and `log_action` from 0049 (FK to `subject_types`, column `actor_account_id`); keep the log append-only.
- Next migration is 0052; next pgTAP file is 089.
- Process notes: force-push is blocked, so each PR used a new `claude/<k>-<timestamp>` branch. The UI evidence gate wants a `UI screenshots:` line inside `## Verification`; the artifact host is blocked here, so read the build job's check-run annotations for the captured screens.

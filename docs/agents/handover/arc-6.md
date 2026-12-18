# Arc 6 handover

Written by the Arc 6 coordinator. Read with `AGENTS.md` and Arc 7's issues. Named agents were not loaded in that session; general-purpose agents followed `.claude/agents/*.md`.

## Merged

- K64 #101 #102; K66 #103 #104; K67 #106 #107; K68 #108 #113 #114; K70 #105; K71 #111 #112 #116 #117 #118; K72 #109 #110
- Decisions K65 (no to both in v1) and K69 (Q13 no; Q14 yes, the reported message and the five before it) use the milestones.md defaults (no PR). K103: web has no push.
- Not in the plan: Spanish (`es`) as a fourth app language, asked by Logan on Dec 18 (#115). Every Spanish string falls back to English with the marker; no `es` text written.

## Open or deferred

- Exit criterion "push arrives on dev builds" is unproven: needs EAS credentials and the K102 two-device check.
- Group chats: no add-members screen (`addToGroupChat` is API only); picker shows the first 100 people you follow; the server lists a group chat only after its first message (client keeps a just-created one; members added before anyone writes don't see it); `send` doesn't lock the conversation row; inactive members count toward the limit; `deliver` doesn't recheck membership for `message.sent`; the store's `dropped` set lasts the session; loadMore keeps a client-added row over the server's until the next refresh.
- Notifications: `mark_seen` by id can mark a row that was folded after the list was read (fix: pass the cursor time; needs SQL); New markers compare server `seen_at` with the device clock; after 5 empty filtered pages the list stops without a "Show more".
- Push: `receipts` read only when send-push runs (cron tick every minute once hosted); duplicate sends are possible (at-least-once, documented in docs/agents/functions.md); `_shared/catalog.ts` imports `packages/` files by relative path, deploy bundling unverified.
- Spanish: `api.publish_rules` has no Spanish body (rules show English); push text for `es` falls back to English like other unchecked keys.
- Flaky test: `ChatThread.test.tsx` passes locally in about 2 s but sometimes passes the 5 s Jest timeout in CI (seen three times; a rerun passes). Speed it up or split it.
- Messaging minors: send length counts UTF-16 units; radiogroup label; badge sums only loaded pages; tab labels generic.
- Settings sign-out (K94) and the deletion grace screen must call `signOutOfApp` so the push token is removed.

## Decisions

- Placeholders in `kernel.config`: `messaging.default_policy` = everyone, `messaging.group_chat_max` = 10, `notifications.dedupe_seconds` = 600, `notifications.push_max_age_minutes` = 60.
- Message push preview (placeholder): sender name only, never message text ("Ana sent you a message.").
- Push permission is asked the first time the member opens Messages or Notifications, once ever; launch only refreshes a granted token.
- Not admitted: `mark_read`, `mark_seen`, `leave_conversation`; exemption rows in supabase/invariant_exemptions.sql (also `set_preference`, token RPCs).
- RLS policy on `realtime.messages` via `messaging.ensure_realtime_policy()` (guarded; hosted needs one call).
- dispatch-events calls send-push once per run after its loop; push failures never fail events. send-push stops new sends after 90 s and hands rows back through `release` with a lease token.
- Bundle baseline moved in #113 (9.2% growth since K55); expo-notifications (#118) fits within budget (2.5% over on Android).
- pgTAP files that read `realtime.messages` must use dynamic SQL (`pg_temp.rt`); CI's db job has no realtime schema.

## Waiting on a person

- Push: EAS project id (`EAS_PROJECT_ID`), FCM v1 key per Android variant, APNs key per bundle id, deploy `send-push --no-verify-jwt` together with `dispatch-events`, Vault secrets for the `kv-send-push` cron tick, `EXPO_ACCESS_TOKEN` only with enhanced push security, K102 device check.
- Decide: whether the no-machine-translation rule covers Spanish, and who writes `es.json`; approve the new header (one language button opening a sheet) and the 2×2 language grid, which differ from the approved mockup (#115); message preview rule, the four placeholders above, re-adding a member who left a group chat.
- Hosted step: `select messaging.ensure_realtime_policy();` once per project.
- Review: migration 0041 (Spanish in the `ui_language` check, `get_rules`), RLS on realtime.messages, the new exemption rows, the expo-notifications dependency (apps/mobile/package.json, packages/notifications/package.json).
- Still open from Arc 5: K63 link domain, hosted Supabase/Expo/Sentry, branch protection, LICENSE, K40 limits, K49 screening provider.

## Next

- Arc 7 starts with K73 (sources schema and subject posts): tech-specs.md §4.14 sources (line 669); K74 decision defaults first.
- Next migration is 0042; next pgTAP file is 079.

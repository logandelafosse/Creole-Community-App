# Legal pages (draft)

Draft text for Nouzòt's privacy policy, terms of use, contact page and delete-account page (K107). English only.

- **Status:** drafts for the Louisiana lawyer review (K108). They are **not legal advice** and **not published**.
- **Open items** are written as `[TODO(owner): ...]`. Find them all with `grep -rn "TODO(owner)" docs/legal`.
- **Hosting:** not decided. Likely the link site (`links.nouzot.app`, K62/K63). Store forms (K109) need the final public addresses of the privacy policy and the delete-account page.
- **Not done yet (follow-up):** links to these pages in the app (Settings, sign-in screen), and the store listings.

| File | Purpose |
| --- | --- |
| `privacy-policy.md` | What is collected, why, who sees it, retention, deletion |
| `terms.md` | Rules of use |
| `contact.md` | How to reach us |
| `delete-account.md` | Public page: delete in the app, or by email without it |

## Keeping the drafts true

Every data statement was checked against this repository. When the code changes, re-check the row below that names it.

## Sources

Paths are under the repository root.

| Claim in the policy | Proof |
| --- | --- |
| Sign-in with Google, Apple, email code | `supabase/migrations/0004_identity.sql` (`identity.sign_in_methods`), `packages/identity/src/emailCode.ts`, `docs/setup/auth.md` |
| Email and provider id come from Supabase Auth | `supabase/migrations/0004_identity.sql` (`accounts.account_id = auth.users.id`) |
| Birth month and year are not stored; result, method and time are | `supabase/migrations/0006_identity_age.sql` (`api.submit_age_check`), `0004_identity.sql` (`accounts.age_checked_at`, `age_method`) |
| Store age signal (Apple, Google) read by the app | `apps/mobile/src/session.ts`, `packages/identity/src/native.ts`, `docs/setup/auth.md` |
| Not-an-adult account closed, erased after 30 days | `0004_identity.sql` (`identity.age_ineligible_retention_days` = 30), `0060_account_purge_daily.sql` (`api.due_purges`) |
| Waiting for an invite: erased after 7 days; waiting for approval: no end date; turned down: erased at the next cleanup (09:15 UTC) | `0007_identity_invites.sql` (`identity.pending_invite_days`, `api.approve_account`, cron `kv-identity-cleanup-pending` at 09:15 UTC), `0146_apple_sign_ups.sql` (`identity.cleanup_pending`; with a stored Apple token the account goes through the next daily purge instead, which revokes the token first) |
| Profile fields: name, bio, place, languages, Kouri-Vini level, photo, professions | `0010_actors.sql` (`member_profiles`), `0012_profiles.sql`, `0167_professions.sql` |
| Only members who chose a profession are in Find people | `0167_professions.sql` (`actors.list_people`) |
| Days the app was opened | `0004_identity.sql` (`identity.active_days`, `api.touch_active_day`) |
| Posts, edits kept as revisions, comments, reactions | `0019_content_posts.sql`, `0020_content_comments.sql`, `0021_content_post_edits.sql` |
| A deleted post or comment is only marked deleted (text stays until the purge) | `0019_content_posts.sql` (`content.delete_post`), `0020_content_comments.sql` |
| Events and groups (places, visibility) | `0046_events.sql`, `0018_groups.sql` |
| Messages stored as plain text, 2000 characters | `0036_messaging.sql` (`messaging.messages.text`); no encryption layer in `packages/messaging` |
| Message report keeps the message and up to five before it | `0036_messaging.sql` (`messaging.message_snapshot`) |
| Messages never screened | `0024_moderation_screening.sql` header, `supabase/functions/screen-content/handler.ts` (`SCREENED`) |
| Posts, comments (and event text through its post) are screened by an outside provider; off without a key | `supabase/functions/screen-content/adapter.ts`, `handler.ts`, `0046_events.sql` (`content.post_screening_text`) |
| Photos: resized, metadata removed before upload | `packages/media/src/index.ts` (`stripJpegMetadata`) |
| `media` bucket (avatars, group photos) public by URL; `claims` private; `posts` private, readable only by people who can see the post, or who can open a moderation case that names the photo, through 15-minute links; `feedback` (screenshots sent with feedback) private, readable in the app only by their owner | `0011_media.sql`, `0063_security_review_fixes.sql`, `0074_private_post_photos.sql` (`kv_posts_select`, `content.post_photo_visible`), `0112_case_photos.sql` (`kv_posts_select_case`, `moderation.may_see_case_photo`), `0081_feedback_screenshots.sql` (`kv_feedback_select`); `packages/media/src/index.ts` (`POST_PHOTO_LINK_SECONDS`) |
| Photos unused for 24 hours are removed; a photo named in an open moderation case counts as used | `0011_media.sql` (`media.orphan_grace_hours`, `media.cleanup_tick`), `0112_case_photos.sql` (`moderation.open_case_photos`) |
| Feedback is a public issue with the text as written and nothing that says who sent it; a text that identifies someone is refused | `supabase/functions/send-feedback/handler.ts` (`issueBody`), `identity.ts`, `0171_public_feedback.sql` |
| Push token and platform stored; message push names sender only | `0038_notifications.sql` (`push_tokens`), `0040_push.sql`, `supabase/functions/send-push/handler.ts` (header) |
| Push token removed at sign-out and at deletion request | `apps/mobile/src/signOut.ts`, `0058_identity_deletion.sql` |
| Link previews fetch the outside page | `supabase/functions/unfurl-link/handler.ts`, `adapter.ts`, `0022_content_link_previews.sql` |
| Outside sources: headlines, teasers, links (no article body); Nouzòt directory import | `0042_sources.sql`, `0048_nouzot_import.sql`, `supabase/functions/sync-sources/handler.ts` |
| Reports (reason, note), evidence copies, moderation log | `0014_moderation.sql`, `0016_moderation_reports.sql`, `0049_claims.sql` (`moderation.actions`), `0052_moderation_actions.sql`, `0055_moderators_log.sql` |
| Claim proof is private to the claimant and moderators | `0011_media.sql`, `0049_claims.sql` |
| Admins see the email of people waiting for approval | `0053_identity_admin.sql` |
| Deletion: hidden at once, 14 days, cancel, sessions ended | `0004_identity.sql` (`identity.deletion_grace_days` = 14), `0058_identity_deletion.sql`, `packages/identity/src/components/DeleteAccount.tsx` |
| Purge runs daily at 09:00 UTC, at most 100 accounts, never the last admin | `0060_account_purge_daily.sql` (`kv-delete-account`, `identity.purge_batch`, `api.due_purges`, `identity.is_last_admin`), `0059_account_purge.sql` (step 0) |
| What the purge erases, step by step | `0059_account_purge.sql` (`kernel.purge_steps`) |
| Storage folders erased, Apple token revoked first (retries up to 3 days: `identity.apple_revoke_retry_days`) | `supabase/functions/delete-account/handler.ts`, `0064_apple_tokens.sql`, `docs/agents/functions.md` |
| Evidence about an erased member kept 365 days (config); the former member's actor id stays and points to no one; the copy is not anonymous (profile and post text) | `0059_account_purge.sql` (header "tombstone", `moderation.evidence_retention_days`, `moderation.expire_evidence` at 09:45 UTC, `moderation.purge_account`), `0016_moderation_reports.sql` (`actors.profile_snapshot`), `0019_content_posts.sql` (`content.post_snapshot`) |
| Moderation log kept with account columns cleared, no expiry | `0059_account_purge.sql` (`moderation.purge_account`); no job deletes `moderation.actions` |
| Job run records 90 days, daily health figures 13 months | `0070_ops_retention.sql` |
| The app counts whether twelve things work, with no name, account or phone; nothing else is counted | `apps/mobile/src/stories.ts`, `apps/mobile/src/sentry.ts` (`safeMetric`); no analytics package in the dependencies |
| About one screen opening in ten is timed, with no name, account, phone, address or website | `apps/mobile/src/traces.ts` (`rateFor`, `safeTransaction`), `apps/mobile/__tests__/traces.test.tsx` |
| Crash and error reports to Sentry (US), phone app only, only in builds with `EXPO_PUBLIC_SENTRY_DSN` | `apps/mobile/src/reporting.ts`, `apps/mobile/src/sentry.ts` (`safeEvent`), `packages/kernel/src/report.ts`, `docs/integrations.md` |
| Hosted at Supabase, us-east-1 | `docs/agents/session-facts.md` |
| Backup copies of photos at Backblaze, deleted 14 days after the photo's record is seen to be gone, at the next daily run; claim proof and screenshots left out | `0156_photo_backup.sql`, `supabase/functions/photo-backup/`, `docs/runbook/photo-backup.md` |
| Link-preview page fetched by our server; images load straight from the outside site in the app | `supabase/functions/unfurl-link/adapter.ts`, `0022_content_link_previews.sql`, `packages/content/src/components/LinkPreviewCard.tsx`, `packages/sources/src/components/ArticleParts.tsx`, `packages/library/src/components/ResourceParts.tsx` |
| An opened article is the publisher's live page, loaded by the member's phone only when they open it; the site's cookies stay on the phone; we add no script of our own to the page, record nothing and send no name or account; the page may see that it was opened from an app (on iPhone the web view package adds its own small listener that tells the app when the page's address changes; the app uses it for Back only) | `apps/mobile/src/post/ArticlePage.tsx`, `ArticlePage.web.tsx`, `apps/mobile/__tests__/article-page.test.tsx` |
| A YouTube video in the library loads YouTube's player only when the member presses play; the player gets the app's ID and no name or account; we record nothing of it | `apps/mobile/src/library/VideoPlayer.tsx`, `VideoPlayer.web.tsx`, `playerPage.ts`, `apps/mobile/__tests__/video-player.test.tsx`, `packages/library/src/components/ResourceDetail.tsx` |
| A Spotify podcast in the library loads Spotify's player only when the member presses play; Spotify can see the app's address and how the player is used; we send no name or account and record nothing of it | `apps/mobile/src/library/PodcastPlayer.tsx`, `PodcastPlayer.web.tsx`, `podcastPage.ts`, `apps/mobile/__tests__/podcast-player.test.tsx`, `packages/library/src/components/ResourceDetail.tsx` |
| Auth sessions and audit log; Edge Function logs hold account ids | `0059_account_purge.sql` (step 110), `supabase/functions/delete-account/handler.ts` |
| Google sign-in through Supabase OAuth; Apple asks for full name and email; Apple refresh token stored encrypted | `packages/identity/src/native.ts`, `0064_apple_tokens.sql` |
| UI language; rules acceptances | `0004_identity.sql` (`ui_language`, `identity.rules_acceptances`) |
| Invite redemptions and attempts | `0007_identity_invites.sql` |
| Rate counters erased at purge | `0015_moderation_limits.sql`, `0059_account_purge.sql` (step 80) |
| Notification settings, inbox, message settings, join requests, event reminders | `0038_notifications.sql`, `0036_messaging.sql`, `0018_groups.sql` (`groups.join_requests`), `0051_event_changes.sql` (`events.reminders`), `0059_account_purge.sql` |
| Internal event log: ids only, deleted 90 days after delivery; purge rewrites the account id to the nil id | `0001_kernel.sql` (`kernel.domain_events`), `0089_event_retention.sql`, `0059_account_purge.sql` (`kernel.forget`) |
| Inbox notifications deleted after 90 days | `0089_event_retention.sql` (`notifications.prune_tick`) |
| Comments by others on your posts erased with the posts | `0059_account_purge.sql` (`content.purge_account`, step 40) |
| Reports on group content also reach the group's queue | `0057_group_moderation.sql` (header) |
| Admins also see claim proof | `0063_security_review_fixes.sql` (`kv_claims_select`) |
| Directory pages (organizations, shops) and library resources from the Nouzòt import | `0048_nouzot_import.sql`, `0047_directory.sql` |
| Push token also dropped when Expo reports the device gone, or after ten newer devices | `apps/mobile/src/signOut.ts`, `0144_push_token_limit.sql` (`notifications.max_devices`) |
| Photo path is the account id plus a random media id (not guessable) | `0011_media.sql` (header), `packages/media/src/native.ts` (`Crypto.randomUUID`) |
| A deleted post's photos are removed by the daily cleanup after the grace period, unless kept evidence (a report on the post or one of its comments) refers to the post; then they stay until the account purge | `0076_deleted_post_photos.sql` (`content.live_post_photos`, `media.referrers`), `0011_media.sql` (`media.orphan_grace_hours`), `0059_account_purge.sql` (`moderation.expire_evidence` removes only tombstoned evidence) |
| Daily jobs: purge 09:00, pending-signup cleanup 09:15, media and rate-counter cleanup 09:30, evidence expiry 09:45 (UTC) | `0060_account_purge_daily.sql`, `0007_identity_invites.sql`, `0011_media.sql`, `0015_moderation_limits.sql`, `0059_account_purge.sql` |

Not provable from this repository (marked `TODO(owner)` in the text): how long database backups last, what Supabase Auth and the hosting provider keep in their own logs, whether Supabase stores Google profile data, the legal entity, the support email, the governing law and the screening provider's name.

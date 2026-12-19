# Arc 8 handover

Written by the Arc 8 coordinator. Read with `AGENTS.md` and Arc 9's issues. Named agents were not loaded (session started outside the repo); general-purpose agents followed `.claude/agents/*.md`.

## Merged

- K87 #142 #147; K88 #148 #150; K89 #154 #157; K90 #143 #144; K91 #149 #156 #158; K92 #153 #159; K94 #152; K96 #155 #161; K97 #160; K98 #162.
- Owner follow-ups from Arc 7: #145 first events sync announces only new events (`content.posts.in_feed`); #146 Add to calendar opens the phone's own calendar on iOS and Android, one event per button (expo-calendar ~58.0.8, needs a new dev build).
- K93, K95 (decisions): no PR; the milestones defaults are in code (English rules only; hidden at once, erased after 14 days; evidence kept `moderation.evidence_retention_days` = 365 placeholder, account id tombstoned).
- Exit criteria met in code and tests: append-only `moderation.actions` (trigger + grants), 096 scans every module schema and `auth` for the purged id, Settings lists every preference.

## Open or deferred

- K98: Sign in with Apple token revocation is reported `skipped` (no stored token). App Store 5.1.1(v) expects it: store Apple's auth code/refresh token at sign-in plus Team ID, Key ID, .p8, Services ID as function secrets. Do before beta builds (K105).
- K98: narrow race (an admin steps down between Storage delete and SQL purge). Deletion can't be cancelled after `purge_at`.
- K97: page posts/events written by the member are deleted with the account; Going members get no cancellation notice; archived groups have no restore RPC; `kernel.forget` scans all `domain_events` (add event retention).
- K87/K89: `list_queue` still lists cases about the caller's own content; reopen race returns a raw unique-violation; a reopened case keeps `opened_at`; no sanction notice to the member (list_notifications refuses suspended accounts).
- K90/K91: `identity.require_admin` ignores the admin's own access state for K30 writes; pending-accounts list has no paging; the log's moderator filter lists current staff only.
- K92: an admin must accept the newest rules before publishing again (admit); filter log note truncates at 1000 chars.
- K96: access token stays valid up to ~1 h after a request (the app signs out globally); `DELETION_GRACE_DAYS` display constant has a drift test.
- #146: iOS usage strings say "Creole Community" (app name waits on K63); iOS may reject an unknown time zone (no retry).
- Flaky: `apps/mobile/__tests__/pages.test.tsx` "retries a failed read" under load.

## Decisions

- Logan: merge on green including migrations, RLS and workflows; monitoring tools free; Supabase free plan; Spanish UI keeps English fallback until he answers.
- `moderation.act`: owners can't act on or read cases about their own content; global moderators' actions log at `global`; organizers can't undo a global hide; admins can't be warned or suspended; suspension sets `suspended`, `moderation.end_suspensions` cron reinstates.
- Roles: `api.set_role` lives in moderation (logs to `moderation.actions`, subject `profile`); last admin can't leave the role, can't request deletion, isn't purged.
- Subject type `community` (nil id) logs word filter and rules changes; not reportable.
- Purge: `kernel.purge_steps` registry run by `api.purge_account` (service_role only), guard `identity.require_purge_due` first (check constraint). Storage under `<account_id>/` is deleted by `delete-account` before the SQL purge; cron `kv-delete-account` 09:00 UTC; `age_ineligible` purges moved there.
- Invariant exemptions: `request_deletion`/`cancel_deletion` exempt from admit and emit (0058, `supabase/invariant_exemptions.sql`).

## Waiting on a person

- Decide: K93 (who writes and checks French and Kouri-Vini rules); K95 (Q1 wording, Q2 retention value, then a privacy policy line); K97 page-content and Going-notice deviations; no cancel after `purge_at`; admins seeing applicants' sign-in email (K90).
- Review: migrations 0052–0060, `supabase/invariant_exemptions.sql` rows from 0058, crons `kv-delete-account`, `moderation.expire_evidence`, `end_suspensions`.
- Deploy `delete-account` (`--no-verify-jwt`, existing Vault secrets); Apple revocation secrets.
- Still open from Arcs 5–7: K63 link domain/app name, hosted Supabase/Expo/Sentry, push keys and EAS, branch protection, LICENSE, K40 limits, K49 screening provider, real Jou Jòrdi/Nouzòt URLs, Spanish rule and `es.json`, header/language grid, message preview.

## Next

- Arc 9 issues are independent except K105 (last). Start with K99 seed data and first imports (tech-specs.md seed sections; reuse K74/K78 importers; English-only seed text, invariant 5), and K103 (decision: web target) can run beside it.
- Next migration is 0061; next pgTAP file is 098.
- Process: force-push is blocked, so each PR uses a new `claude/<k>-<timestamp>` branch; split PRs at 1000 production lines (tests count). UI PRs need a plain `UI screenshots:` line in `## Verification`. Worktrees: `/mnt/project-files/.task-notes/<thread>/mkwt.sh` (run with bash).

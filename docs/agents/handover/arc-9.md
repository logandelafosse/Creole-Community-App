# Arc 9 handover

Written by the Arc 9 coordinator. Read with `AGENTS.md` and Arc 10's issues. Named agents were not loaded (session started outside the repo); general-purpose agents followed `.claude/agents/*.md`. The GitHub repo is now `logandelafosse/Creole-Community-App` (the old name redirects, but a PATCH to it does nothing).

## Merged

- K99 #164 (0061 seed: Chinbo page, Music and Louisiana History groups, suggestions, hold-only word filter; owner-only `scripts/db/bootstrap.mjs invites|admin`; placeholders listed in 0061's header).
- K106 #167 (0062 `ops` schema, `api.health_checks()`, `api.weekly_report()`, `docs/runbook/`). K100 #168 (a11y audit, contrast tests, checklist in `docs/testing.md`).
- K102 #176 (0063: claim-proof Storage read needs `can_participate`; `require_admin` and `list_word_filter` refuse inactive admins; `docs/security/review-2026-12.md`; query-plan test 102; bundle scan for PEM and service JWTs).
- K101 #178 (six Maestro journeys on the fake client, nightly; `report` job opens a `bug` issue on a failed night). K103/K104 #174 (ADR 0012 proposed; `tools/release/prepare-web.js`; `sitemap: false` and `+not-found` redirect).
- Apple revocation (Arc 8 leftover): #175 (0064 token in Vault, revoke at purge, retry capped by `identity.apple_revoke_retry_days`), #179 (`apple-token` function, 0065 per-account limit; replaces #177).
- Expo Go: #180 (reanimated 4.7.1, worklets 0.13.0, gesture-handler ~3.3, expo-web-browser ~58.1 pinned with root overrides; `inExpoGo()`; guard `tools/expo-go/check.js`). K105 repo parts #181 (`submit.production` Android internal draft, `docs/beta/`, beta issue form, `beta` label).

## Open or deferred

- Bugs filed: #165 selected states below 3:1 (design), #166 web screen readers (reporting a message by keyboard is WCAG A), #169 public media bucket (Major, decision), #170 unbounded uploads, #171 queue lists own-content cases, #172 feed/conversation cost, #173 CI lacks Storage/Realtime, #182 typecheck after local `expo start`.
- K100: device passes (largest text, TalkBack, VoiceOver, web) not done. K101: "three nights in a row" only after merge. K102: advisors and hosted Storage/Realtime run wait on a dev project.
- K106: no delivery yet (`health-watch` M6 needs hosted secrets); `job_runs` for send-push, screening sweep, sync (M3); queue rows for held posts, pending accounts, claims; four weekly measures are provisional (the PRD isn't in the repo).
- K105 itself (builds, TestFlight, Play, prod seed, codes) is all owner steps: `docs/beta/README.md`.
- Expo Go: not tried on a phone; no push or phone calendar in Go; Apple/Google sign-in in Go need `exp://**` on the dev project. Fake account data only until hosted dev exists.
- Bundles are near budget: web +9.2%, Android +8.8%, iOS +8.7% of a 10% allowance.

## Decisions

- Logan (Dec 19): no Kouri-Vini translations for now; English fallback with the marker everywhere. The app must run in Expo Go; the guard fails any native module Expo Go lacks unless `tools/expo-go/allow-list.json` gives a reason.
- Maestro runs on the fake client (`apps/mobile/src/fakeAccount.ts`, two accounts); a contract test pins it to `database.types.ts`.
- Health-check thresholds live in `ops.expectations`; every cron job and sync writes `kernel.job_runs` and gets a row (AGENTS.md).
- Seed and bootstrap functions are owner-only (no grants); prod seeding goes through `migrate.mjs`, never seed.sql.
- Apple revocation retries until `purge_at` + 3 days (placeholder), then purges and logs `apple_revoke_failed`.

## Waiting on a person

- Decide: K103 (web for members, host: Cloudflare Pages recommended, GitHub Pages alternative), four weekly measures, #165, #166, #169, placeholders in 0061 (K40, K51, K60, K74), `identity.apple_revoke_retry_days` (3), `identity.apple_token_min_seconds` (60), the nightly fake-client APK as a download (asked, unanswered), alert path (email and ntfy).
- Do, in `docs/beta/README.md` order: Expo account and EAS project, Apple Developer Program, Play Console, Supabase dev and prod (free), custom SMTP on prod before inviting anyone, migrate and bootstrap, push keys, Apple key secrets, deploy `delete-account` and `apple-token`, web host, K63 domain and app name, builds and submits, testers and codes.
- Still open from Arcs 5 to 8: see `docs/agents/handover/arc-8.md` "Waiting on a person".

## Next

- Arc 10 (K107–K110) depends on K105's owner steps; K107 (privacy policy, terms, contact page) can start now: it needs Logan's K95 answers for the retention line, and #169's decision for the photo line.
- Next migration is 0066; next pgTAP file is 105.

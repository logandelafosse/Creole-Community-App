# Handoff: the Nouzòt app (Louisiana Creole community app)

Written 2026-12-22 for an agent who starts with this repository and nothing else. Read this file first, then `AGENTS.md`, then the newest arc handover (`docs/agents/handover/arc-9.md`).

Each section says where its facts were checked. "Repo" means a file in this repository on `main` at commit `33dd022` (PR 195). "Owner's record" means the project owner's own planning notes and conversations, which live outside this repository; those facts are written down here so you don't need them. Where the two disagree, the newer of them is named.

No secret, password, key or connection string is in this file or anywhere in the repo. Variables are named, never valued (`docs/agents/session-facts.md`).

## 1. What the app is

Nouzòt is a community app for Louisiana Creole people, Kouri-Vini speakers and learners, and the organizations that serve them. Members post, comment, react, follow, join groups, message each other, read Jou Jòrdi headlines, browse Nouzòt resources and a directory of organizations, and go to events. It runs on iOS, Android and web from one Expo app. v1 starts as an invite-only beta, then opens sign-up. Members are 18 or older. Moderation, reporting, blocking and in-app account deletion are part of v1. (Repo: `PRODUCT.md`.)

The project owner is Logan (GitHub `logandelafosse`). He makes the product decisions and owns every hosted account.

- **Store name:** `Nouzòt`; the test app is `Nouzòt (Dev)`. (Repo: `apps/mobile/app.config.ts`, `VARIANTS`.)
- **App IDs:** `app.nouzot.community`, and `app.nouzot.community.dev` for the test app, on both stores. A bundle ID can't change after the first store upload. (Repo: `docs/beta/README.md` step 1.)
- **Domain:** `nouzot.app`. It already serves a separate Nouzòt website (a dictionary and library) from its own Supabase project, `LAFrenchLearner`, which is not this app's. Logan plans to replace that website with this app's web version later. Nouzòt's content reaches the app only as an outside source (the `sources` module). (Repo: `docs/agents/session-facts.md`; owner's record, 2026-12-19.)

## 2. Stack and repo layout

Checked in the repo (`AGENTS.md`, `package.json`, `apps/mobile/package.json`, `.nvmrc`).

- **Client:** Expo SDK 58 (`expo ~58.1.3`), Expo Router, React Native Reusables on NativeWind. Node 22.
- **Back end:** Supabase (Postgres, Auth, Storage, Realtime, Edge Functions in Deno).
- **Monorepo:** npm workspaces.

| Path | What it holds |
| --- | --- |
| `apps/mobile/app/` | Expo Router routes. Screens are shallow and never import `@supabase/*`. |
| `apps/mobile/src/fakeAccount.ts` | The stand-in client used by Expo Go demos, Maestro and `EXPO_PUBLIC_FAKE_ACCOUNT=1`. |
| `packages/<module>/` | One package per module: `actors`, `catalogs`, `content`, `events`, `feed`, `graph`, `groups`, `identity`, `kernel`, `library`, `localization`, `media`, `messaging`, `moderation`, `notifications`, `sources`, `ui`. `src/index.ts` is platform-neutral; `src/native.ts` and `src/components/` hold React Native code. |
| `supabase/migrations/` | Migrations `0001` to `0070`. The next free number is `0071`. |
| `supabase/tests/` | pgTAP tests. File numbers run to `107`; use `108` next. |
| `supabase/functions/` | Edge Functions: `apple-token`, `delete-account`, `dispatch-events`, `media-cleanup`, `ping`, `screen-content`, `send-push`, `sync-sources`, `unfurl-link`. |
| `supabase/invariant_exemptions.sql` | Write RPCs excused from `moderation.admit`, each with a reason. |
| `scripts/db/` | `migrate.mjs` (apply migrations to a hosted project), `bootstrap.mjs` (invite codes, first admin), local database helpers. |
| `tools/` | Lint plugin for layers, Expo Go guard (`tools/expo-go/`), smoke tests, release prep, accessibility checks. |
| `.agents/` | Named agents (`.agents/agents/`), PR gate scripts (`.agents/scripts/`). `.claude/agents/` and `.opencode/agents/` mirror the agents. |
| `link-site/` | The share-link fallback site (K63), still on the placeholder domain. |
| `docs/` | See section 9. |

The architecture rests on five invariants (layers, `content.visible_to`, `moderation.admit`, `domain_events`, the Kouri-Vini text rule). They are in `AGENTS.md` and a test fails if `AGENTS.md`, `REVIEW.md` and the pstack setup drift apart. Read them before you write any code or SQL.

## 3. How the work is run

The build is done by agents, with Logan deciding. The rules are in `AGENTS.md`; the short version:

- **Plan:** 110 issues, K1 to K110, in 10 arcs, in build order. Section 5 gives each arc's state, and section 6 has the open issues in full. The owner's full plan (`milestones.md`, `tech-specs.md`, `issues.json`) is not in this repo. `docs/agents/issue-tracker.md` names Linear (team Bioready, project "Louisiana Creole community app") for planning, but Linear's free plan holds only 50 of the 110 issues (owner's record), so don't expect to find every K-code there. Bugs go to GitHub Issues with the `bug` label.
- **One PR per issue,** titled with its K-code. Run `npm run pr-ready` before opening the PR; it runs what CI runs. Follow `.github/pull_request_template.md`. UI PRs need a `Design:` line.
- **Roles:** a build session coordinates and doesn't implement. It starts named agents (`coding-specialist`, `reviewer`, `fixer`, `explore`, `general`). Tests come first.
- **Merge on green.** Logan's standing rule since 2026-12-15, his words: "Agents merge on green". Merge once the reviewer passes the PR and all 8 checks pass. On 2026-12-15 he also chose not to hold database, security-rule or CI-workflow PRs for his review. (Owner's record.) `AGENTS.md` still lists `.github/workflows/`, auth configuration, RLS policies, existing migrations and `kernel.invariant_exemptions` under "Things that need a person", and on 2026-12-22 the guardrails PR (194), which changed `.github/workflows/ci.yml`, was held for his explicit yes before it merged. When a PR touches one of those, tell him what it changes and ask before merging.
- **A new coordinator per arc.** When an arc's last PR merges, the coordinator copies `docs/agents/handover/TEMPLATE.md` to `docs/agents/handover/arc-<n>.md`, fills it in, merges it, and stops. The next arc starts in a fresh session. (Repo: `AGENTS.md`.)
- **Limits:** about 1,000 production lines per PR (warning over 250), 2,000 test lines. Split an issue before coding if it would go over about 600.

### Checks

CI (`.github/workflows/ci.yml`) runs 8 required checks: `build`, `db`, `functions`, `i18n`, `lint`, `secrets`, `test`, `typecheck`. All 8 passed on `main` at `33dd022` (checked 2026-12-22 through the GitHub API). Other workflows: `pr-gates.yml` (PR size, design line, stacking), `smoke.yml` (nightly Maestro journeys on an Android emulator with the fake client; not required), `local-stack.yml`. `docs/testing.md` lists every check. Branch protection is not turned on yet; that is Logan's to do.

### Rules from Logan that hold across the build

Each is his decision, quoted where his words were recorded (owner's record, dates 2026-12-15 to 2026-12-22).

1. **No machine translation of Kouri-Vini or French.** His words: "We should have no translations for Kouri-Vini/Creole right now because LLMs do not do it well." The interface ships in English; choosing French, Kouri-Vini or Spanish shows English with a marker. Add keys in English only and leave `fr` and `lou` empty. Never write, complete or guess Kouri-Vini or French text anywhere: code, catalogs, seed data, tests, store listings. `scripts/check-kv-text.mjs` enforces part of this. (Also repo: `AGENTS.md` invariant 5.)
2. **Expo Go must keep working.** His words: "We want to be able to use expo go." `tools/expo-go/check.js` fails any native module Expo Go lacks unless `tools/expo-go/allow-list.json` gives a reason. Push and the phone's own calendar don't run in Expo Go; the app falls back. (Repo: `docs/setup/local.md`, "What Expo Go can't do".)
3. **Monitoring tools must be free.** His words: "les outils doivent être gratuits". No paid tiers or paid add-ons for monitoring. The plan uses Sentry's free plan, ntfy, Upptime and rclone; no self-hosted servers.
4. **Supabase hosting is on Pro.** On 2026-12-18 he chose to stay on the free plan; on 2026-12-19 he moved the organization to Supabase Pro himself ("I went ahead and paid for supabase pro"). The Pro decision is the current one. Other paid services still need his yes before anyone signs up for them.
5. **Agents don't touch hosted resources.** They don't create or change Supabase projects, Expo/EAS settings, store consoles or secrets, and don't run `migrate.mjs` or `bootstrap.mjs` against a hosted project. Logan runs those. (Repo: `AGENTS.md`, `docs/agents/session-facts.md`.)
6. **Add to calendar** opens the phone's own calendar (expo-calendar) on iOS and Android, one event at a time. The first events sync announces only new events. (Decided 2026-12-18.)

## 4. Environments and accounts

Names and project refs only. Checked in the repo (`docs/agents/session-facts.md`, `docs/beta/README.md`) and the owner's record.

| Environment | Supabase project | Ref | App variant |
| --- | --- | --- | --- |
| local | Container Postgres (`npm run local:start` or `npm run db:up`) | none | dev client or Expo Go |
| dev (test) | `LACreoleCommunityApp-Dev` | `llubcuglktmufqjbllvv` | `Nouzòt (Dev)`, `app.nouzot.community.dev`, scheme `nouzot-dev` |
| prod (live) | `LACreoleCommunityApp` | `wvrcauxtrqdyqtwryadz` | `Nouzòt`, `app.nouzot.community`, scheme `nouzot` |

Both projects are in the Supabase organization `LACreoleCommunityApp`, region us-east-1, on Supabase Pro, created 2026-12-19. `LAFrenchLearner` (organization `LAFrenchLearnerOrg`) is the nouzot.app website's database and is not this app's.

**State of the hosted projects (2026-12-22):** both are empty. No migration has been applied to either. Logan has been trying to run `node scripts/db/migrate.mjs apply --env dev` from his own computer; on 2026-12-22 the Supabase Session pooler refused the password stored in his local `.env.dev` five times ("password authentication failed"). The next step is his: reset the dev database password in the Supabase dashboard, put it in `.env.dev`, then run `apply` and `verify`. (Owner's record.)

Variables the scripts and app read (values are never in the repo):

- `scripts/db`: `SUPABASE_DEV_REF`, `SUPABASE_DEV_DB_URL`, `SUPABASE_PROD_REF`, `SUPABASE_PROD_DB_URL`, and for `verify` also `SUPABASE_<ENV>_URL` and `SUPABASE_<ENV>_PUBLISHABLE_KEY`. They come from the shell or a gitignored `.env.dev` / `.env.prod` in the repo root.
- App: `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `EXPO_PUBLIC_LINK_DOMAIN` (placeholder `links.example.com` until K63 is decided), `EXPO_PUBLIC_FAKE_ACCOUNT`, `EAS_PROJECT_ID`.
- Server-only secrets are listed by name in `docs/agents/session-facts.md`, "Server-only secrets".

Accounts that don't exist yet, all Logan's to create: Expo account and EAS project, Apple Developer Program, Google Play Console, Sentry (free). `apps/mobile/eas.json` already has the `production` build and submit profiles.

## 5. Status, arc by arc

Checked against `git log` on `main` and the handover files.

| Arc | Goal | State |
| --- | --- | --- |
| 1 Foundations | Every PR runs every check; layer rules can't break silently | Done, merged 2026-12-15 |
| 2 Database foundation | Tested rails for tables, views, RPCs and events | Done, merged 2026-12-15 |
| 3 Sign-in and onboarding gate | Choose a language, sign in, pass the gate, land on the tabs | Done |
| 4 Actors, graph, safety core | Profiles, follow, block, mute, report, one write gate | Done |
| 5 Posts, groups, feed | Handover `arc-5.md` | Done (PR 100) |
| 6 Messages and notifications | Handover `arc-6.md` | Done (PR 119) |
| 7 News, events, library, directory | Handover `arc-7.md` | Done (PRs 120–141) |
| 8 Moderation tools, admin, account lifecycle | Handover `arc-8.md` | Done (PR 163) |
| 9 Beta readiness (K99–K106) | Seed data, a11y pass, Maestro, security review, web target, beta steps, runbook | Repo work done (PRs 164–183, handover `arc-9.md`). The beta itself (K105) is all owner steps and hasn't started. |
| 10 Public launch (K107–K110) | Privacy policy and terms, lawyer review, store listings, open sign-up | Not started. Waits on the beta. |

### Since the Arc 9 handover (2026-12-19 to 2026-12-22)

All merged to `main` with checks green:

- PR 185, 186, 187: the prod Supabase project recorded; app renamed to Nouzòt (`app.nouzot.community`); setup docs put the dev project first, then prod, on Pro.
- PR 188: `scripts/db` uses the `pg` npm package instead of a global `psql`, and reads a gitignored `.env.dev` / `.env.prod` (Logan asked for no global psql install).
- PR 192: `send-push` and the screening sweep write `kernel.job_runs` records, so their health checks now run (monitoring plan item M3).
- PR 193: daily SLO roll-up (`ops.sli_daily`, `api.sli_report`), migration `0067_ops_sli_daily.sql`, runbook `docs/runbook/slo-report.md` (M5). Three measures, each 99% over 28 days; a percentage shows only after 200 events.
- PR 194: 12 guardrails from the Dec 18 review of agent PRs: `useRequestGate` in `@kv/kernel`, hidden profiles in follower lists (`0069_hidden_follow_lists.sql`), the `write_listed` invariant rule (`0068`), `npm run lint:db`, the French/Kouri-Vini word check, `pr-ready --changed`, `db:up`, `types:pull`, `restack`, stacked-PR gates.
- PR 196: PRs 193 and 194 had both added a migration numbered 0067; PR 196 renamed `0067_hidden_follow_lists.sql` to `0069` with a one-time approved-renames exception in the database check (Logan approved the exception).
- PR 195: retention cleanup, `0070_ops_retention.sql`. A daily job deletes run records older than 90 days and daily SLO figures older than 13 months (Logan's yes, 2026-12-22). Each length is a `kernel.config` value with a floor.

In progress when this was written: the guardrails session was adding a check that fails when two migrations share a number, run against the newest `main` before merge (Logan said yes on 2026-12-22). Look for that PR before you add a migration; until it lands, check `supabase/migrations/` on the newest `main` for the next free number yourself.

## 6. What still needs to be done

### 6.1 Waiting on Logan to do (the beta, K105)

`docs/beta/README.md` is his 30-step checklist, with commands. Where it stands on 2026-12-22 (owner's record):

- **Done:** step 1 (app name and IDs), step 8 (Supabase dev and prod projects).
- **Next:** step 10, applying migrations to dev, blocked on the password reset in section 4. Then step 9 (sign-in setup, and custom SMTP on prod before any invite: Supabase's built-in sender sends only a few emails an hour, and the sender must be free), step 11 (first run: invite codes, his admin account, rules, word filter, first Nouzòt import), step 12 (deploy functions and Vault secrets), step 14 (Apple token revocation, required before Apple reviews a build).
- **Then:** Expo and EAS (5), Apple Developer (6), Play Console (7), EAS environment values (18), push keys (19), device checks (20), builds and submits (21–25), testers and invite codes (26–30).

Agents can help around these steps: once Logan gives the EAS project ID or the App Store Connect app ID, an agent adds them to `app.config.ts` / `eas.json` (both public values). Once he answers Apple's encryption question, an agent sets `ios.config.usesNonExemptEncryption`. When `releaseStatus` can move to `completed`, an agent changes it. Agents turn beta feedback into GitHub issues labelled `bug` and `beta`.

### 6.2 Decisions waiting on Logan

The build uses the stated default until he answers. Sources: `docs/agents/handover/arc-5.md` to `arc-9.md`, "Waiting on a person"; the owner's launch checklist (2026-12-18, last changed 2026-12-19).

| Decision | Default now | Blocks |
| --- | --- | --- |
| #169: photos in the public media bucket can be opened by URL, including private-group and hidden posts (Major) | Unfixed; flagged as the top item before the beta | The photo line of the privacy policy (K107) |
| K62/K63 share-link domain | `links.example.com` placeholder; suggested `links.nouzot.app` | Links shared before it's set won't open |
| Tester feedback channel (beta step 3) | Replies to the invite email | Nothing |
| #165, #166 accessibility bugs: fix before the beta? | Open | Nothing yet |
| K103 web host and what web shows (ADR 0012, proposed) | Members-only web app on a free static host; Cloudflare Pages suggested, GitHub Pages also works | K104 deploy |
| Placeholders in `0061_seed_beta.sql` header (K40 limits, K51 feed cap, K60, K74); `identity.apple_revoke_retry_days` (3), `identity.apple_token_min_seconds` (60) | Placeholder values | Nothing |
| Four success measures in `api.weekly_report()` | Provisional | Nothing |
| How alerts reach him (email, ntfy, or both) | Nothing is sent; run `select * from api.health_checks();` daily | `health-watch` (monitoring M6) |
| ADRs 0009–0011 (five tabs, Expo web, no database per PR) | Plan defaults; 0011 is "proposed" | Nothing |
| New header (one language button) and 2×2 language grid, which differ from the mockup | As built | Nothing |
| Message push shows the sender's name only | As built | Nothing |
| Dark mode colours and app fonts | As built (`docs/design/README.md`) | Nothing |
| Account deletion: a member's page content is deleted with the account; event registrants aren't told; no undo after the 14-day window; admins see applicants' sign-in email (K90) | As built | Nothing |
| K93: who writes and checks French and Kouri-Vini rules text | English only | Nothing |
| K95: deletion wording (Q1) and evidence retention (Q2); 365 days for now | Config value | K107 |
| Spanish: translator, or may agents write it? (asked 2026-12-18, unanswered; PR 115 added Spanish as an English fallback) | English fallback, nothing written | Nothing |
| Nightly fake-client Android APK as a download (asked, unanswered) | Not offered | Nothing |
| K49 screening provider | Screening off | Optional for the beta |
| A LICENSE for the code; a support email | None | Store listings (K109) |
| Real Jou Jòrdi `feed_url` and Nouzòt `export_url` | Not set | First import (beta step 13) |
| Branch protection with the 8 required checks | Off | Nothing |

### 6.3 Open GitHub issues and PRs (checked 2026-12-22)

- **Bugs:** #165 and #166 (accessibility), #169 (public media bucket, Major, needs his decision), #170 (unregistered uploads never removed, no upload cap), #171 (moderation queue lists cases about the caller's own content), #172 (feed and conversation list cost per page at launch volume), #173 (CI doesn't exercise Storage and Realtime policies), #182 (typecheck fails after a local `expo start`, typed routes).
- **Dependabot PRs:** #189 (expo-sdk group), #190 (production group), #191 (dev-tooling group). Not reviewed. An Expo SDK bump must keep Expo Go working (rule 2) and keep the pinned versions in the root `package.json` `overrides` consistent (`arc-9.md`, Expo Go).

Bugs #170, #171, #172, #173 and #182 need no decision; agents can fix them, one PR each.

### 6.4 Repo work agents can do now, in order

1. Check that `main` is green and whether the duplicate-migration-number check (section 5) has merged.
2. Fix #171, #170, #182, then #172 and #173. Each is its own PR, merged on green.
3. Review and merge the Dependabot PRs one group at a time, with the Expo Go guard green. Ask Logan before an Expo SDK major bump, since Expo Go on the phone runs only the newest SDK.
4. Start Arc 10's K107 draft (privacy policy, terms, contact page, account deletion request page) in English. Use the defaults: 14-day deletion, evidence retention as the config value (365 days for now), screening by an outside provider not yet chosen, messages never sent to screening. Mark the retention and photo lines as waiting on K95 and #169. Draft text is not legal advice; hosting can share the link site.
5. Device passes from K100 (largest text, TalkBack, VoiceOver, web) need a build that can run on a device; they are listed in `docs/testing.md`.
6. Keep the Arc 9 leftovers from `arc-9.md` "Open or deferred" in view: no `health-watch` delivery yet (needs hosted secrets), queue backlog rows for held posts, pending accounts and claims, and bundle sizes near budget (web +9.2%, Android +8.8%, iOS +8.7% of a 10% allowance).

### 6.5 Arc 10 (after the beta)

From the owner's plan (`issues.json`, written 2026-12-15). Arc 10's exit: the lawyer review issue is closed, both store reviews pass, and sign-up mode is `open` in prod with the switch back to `invite_only` rehearsed.

- **K107 Privacy policy, terms and contact page** (blocked by K95). Public URLs for a privacy policy, terms of use and contact details. The policy states what is collected, the age check, the 14-day deletion, evidence retention, outside screening of posts and comments, and that messages are not sent to the screening provider. Links in Settings and on the sign-in screen, plus a public page on how to request account deletion. Done when both store listings point to live URLs and the policy matches the real data flows.
- **K108 Louisiana lawyer review** (blocked by K29, K107). Logan gives a Louisiana lawyer the 18+ age gate design, what the app stores about age, the store age signals, the privacy policy, terms and community rules; the lawyer confirms the reading of Louisiana HB 37, R.S. 9:2717.2 and the store age-signal rules. Required changes become issues. Public launch waits on it. This is a checklist item, not a legal conclusion.
- **K109 Store listings, compliance walk-through, age-signal check** (blocked by K105, K107, K29). Listings, screenshots, age rating, data safety and privacy answers; a walk-through of store rules on a production build (in-app deletion, report on every post, comment, profile and message, block, rules at sign-up, contact details); App Store and Play age signals tested on production-profile builds, including the fallback. Listing text in English; no Kouri-Vini text is invented.
- **K110 Public release and open sign-up** (blocked by K108, K109, K106). Submit builds for review, set launch config values, rehearse `setSignUpMode('open')` on dev, and switch prod to open sign-up only when Logan says so. Opening sign-up is one admin action, no code change.

## 7. Known issues and traps

- **Two PRs, one migration number.** It happened on 2026-12-22 (section 5). Before you add a migration, check the newest `main`. Renaming a merged migration is refused by the `db` check; don't work around it.
- **Never edit `packages/kernel/src/database.types.ts` by hand.** Use `npm run types:pull` after CI's `db` job.
- **The hosted databases are empty.** Anything that needs hosted data (Supabase advisors, hosted Storage and Realtime checks, `health-watch`, push) waits on Logan's migration run.
- **Expo Go limits.** No push or phone calendar in Go; Apple and Google sign-in in Go need `exp://**` in the dev project's redirect URLs, never in prod's. Expo Go hasn't been tried on a phone yet (`arc-9.md`).
- **Local `expo start` breaks typecheck** until #182 is fixed (typed routes files).
- **GitHub repo name.** The repo is `logandelafosse/Creole-Community-App`; the lowercase name redirects for reads, but a PATCH to the old name does nothing (`arc-9.md`).
- **The repo is public** (since 2026-12-17, for free Actions minutes). Never commit secrets, testers' emails, invite codes or members' content.
- **Agents run `migrate.mjs` and `bootstrap.mjs` only against local databases.**

## 8. Where to find more

In this repo:

| Need | Read |
| --- | --- |
| Rules, workflow, checks | `AGENTS.md`, `REVIEW.md`, `docs/testing.md` |
| Vocabulary and product intent | `CONTEXT.md`, `PRODUCT.md` |
| What each arc did, open items, decisions | `docs/agents/handover/arc-5.md` to `arc-9.md`, newest first |
| Environments, migrations, first run, push, screening, Apple revocation, secrets by name | `docs/agents/session-facts.md` |
| Run the app locally, in a browser, in Expo Go | `docs/setup/local.md` |
| Sign-in setup (Google, Apple, email code) | `docs/setup/auth.md` |
| Logan's 30 beta steps | `docs/beta/README.md`, `docs/beta/tester-guide.md` |
| Decisions | `docs/adr/0001` to `0012` |
| Module rules, SQL conventions, Edge Functions, tracker | `docs/agents/domain.md`, `sql.md`, `functions.md`, `issue-tracker.md`, `pstack.md` |
| Layers | `docs/architecture/layers.json`, `layers.md` |
| Design | `docs/design/README.md` |
| Operations, alerts, health checks, SLOs | `docs/runbook/README.md` and its pages |
| Security review | `docs/security/review-2026-12.md` |
| Spikes behind ADRs | `docs/spikes/` |
| Bugs | GitHub Issues, label `bug` |

Outside this repo, owned by Logan (you may not have access; ask him if you need them): the full plan (`milestones.md` with every K-code's table, `tech-specs.md`, `issues.json` with each issue's scope and acceptance criteria), the architecture document and PRD they were written from, the monitoring plan v2 that the runbook's M-codes refer to, the Dec 18 agent toil review behind PR 194, and his launch checklist, which tracks the decisions in section 6.2.

# Beta: from zero to testers posting (K105)

The owner's checklist for the first beta: production builds on TestFlight and Google Play internal testing, a migrated and seeded prod Supabase project in invite-only mode, and invite codes sent to the founding group. Each step says who does it. "Logan" steps need his accounts, consoles or money; agents don't create accounts, credentials or hosted resources (`AGENTS.md`, "Things that need a person"). Steps that already have a page link to it instead of repeating it.

Facts about Expo, Apple and Google were read from their docs on 2026-12-19. A step marked [verify] could not be checked; check it in the console when you get there.

What the repo already has: the `production` build profile and a `production` submit profile in `apps/mobile/eas.json` (Android uploads to the internal testing track as a draft; iOS has no account values yet), the tester note `docs/beta/tester-guide.md`, and the GitHub issue form "Beta feedback or bug" (`.github/ISSUE_TEMPLATE/beta-feedback.yml`, labels `beta` and `bug`).

## A. Decide first

These can't be undone easily, so settle them before the first upload.

1. **App name and bundle IDs** (Logan, done 2026-12-19). The prod app is `Nouzòt`, `app.nouzot.community`; the dev app `Nouzòt (Dev)`, `app.nouzot.community.dev` (`VARIANTS` in `apps/mobile/app.config.ts`, [App variants and builds](../agents/session-facts.md#app-variants-and-builds)). A bundle ID can't change after the first store upload; the store name can.
2. **Share link domain** (Logan, decision K62/K63). The domain is decided: `links.nouzot.app`, and the app uses it without any setting (`EXPO_PUBLIC_LINK_DOMAIN` can override it, [Client configuration](../agents/session-facts.md#client-configuration-eas-environments)). Still to do: point DNS for `links.nouzot.app` at the link site host. The link site (K63), iOS associated domains and Android app links are not built yet. The beta can start without them; links shared during the beta then won't open.
3. **Feedback channel** (Logan). The default is replies to the email that carries each invite code: no account needed, and private. Testers with a GitHub account may also use the public "Beta feedback or bug" form, and iPhone testers can send feedback through TestFlight. If you choose differently, change the "Tell us what you think" part of the note you send (step 29).
4. **Privacy policy** (Logan). Neither store asks for one before internal testing (Play exempts internal-only apps from the Data safety form), but the App Store listing, Play's closed and production tracks, and the Data safety form all need it. Open points that feed it: K95 (evidence retention) and the screening provider. [verify] whether TestFlight external testing asks for a privacy policy URL in App Store Connect.

## B. Accounts

5. **Expo account and EAS project** (Logan). Sign up at expo.dev, install EAS CLI (`npm install --global eas-cli`), `eas login`, then `cd apps/mobile && eas init`. The app config is a `.ts` file, so `eas init` can't write the project ID into it: give the ID to an agent to add to `app.config.ts` (it is public, not a secret), or set `EAS_PROJECT_ID` in your shell and in each EAS environment. Push needs it ([Turning on push](../agents/session-facts.md#turning-on-push-needs-logan-not-done-yet), step 1). The free plan has a monthly build allowance; check the current number on Expo's pricing page [verify].
6. **Apple Developer Program** (Logan). A paid yearly membership is required to upload to TestFlight (price on Apple's enrollment page [verify]). Enrolling as an organization shows the organization as the seller and needs a D-U-N-S number; enrolling as yourself shows your name [verify].
7. **Google Play Console** (Logan). A developer account with a one-time fee and identity checks [verify]. Then **Create app**: name, default language, app (not game), free, and the declarations. Personal developer accounts made after November 2023 must run a closed test with a set number of testers for 14 days before production [verify]; this doesn't block internal testing.
8. **Supabase dev and prod projects** (Logan, done 2026-12-19): organization `LACreoleCommunityApp` on Supabase Pro, us-east-1; dev `LACreoleCommunityApp-Dev` (ref `llubcuglktmufqjbllvv`), prod `LACreoleCommunityApp` (ref `wvrcauxtrqdyqtwryadz`). Note their refs and database URLs as `SUPABASE_DEV_*` and `SUPABASE_PROD_*` ([Applying migrations](../agents/session-facts.md#applying-migrations-to-hosted-projects)). `LAFrenchLearner` stays the nouzot.app website's project.

## C. Back end, dev first, then prod

Do each step on dev, try it with a dev build or Expo Go, then repeat on prod.

9. **Sign-in** (Logan): [Sign-in setup](../setup/auth.md): Google, Apple, email code, redirect URLs. Testers sign in by email code, so set up **custom SMTP** on prod before inviting anyone ([Email code](../setup/auth.md#email-code-k28), step 4): Supabase's built-in sender sends only a few emails an hour. The sender must be free (owner rule) [verify which free sender].
10. **Migrations** (Logan): after `npm ci` (no psql needed), put `SUPABASE_DEV_REF` and `SUPABASE_DEV_DB_URL` in `.env.dev` in the repo root (gitignored; `.env.prod` the same for prod), then `node scripts/db/migrate.mjs apply --env dev` and `verify --env dev`; then the same with `--env prod` ([Applying migrations](../agents/session-facts.md#applying-migrations-to-hosted-projects)).
11. **First run** (Logan): invite codes, your admin account, the rules, the word filter and the first Nouzòt import, in order ([First run on a hosted project](../agents/session-facts.md#first-run-on-a-hosted-project-k99-owner-steps)). Sign-up mode starts as `invite_only`; check that Admin, "Who can sign up" shows "Invite code needed" ([Pausing sign-ups](../runbook/pause-sign-ups.md) explains the modes).
12. **Functions and cron secrets** (Logan): deploy the functions and store the Vault secrets ([Turning on the outbox dispatcher](../agents/session-facts.md#turning-on-the-outbox-dispatcher-per-hosted-project-not-done-yet)).
13. **Jou Jòrdi and Nouzòt content on day one** (Logan): set Jou Jòrdi's real `feed_url` and Nouzòt's `export_url`, run the import with announcing off, check the library and directory, then turn announcing on (same page, step 5). The seeded pages and groups come with the migrations.
14. **Apple token revocation** (Logan): required by App Store guideline 5.1.1(v) before Apple reviews the build ([Turning on Apple token revocation](../agents/session-facts.md#turning-on-apple-token-revocation-needs-logan-before-beta-builds-k105)).
15. **Screening** (Logan, optional for the beta): off until a provider is chosen ([Turning on screening](../agents/session-facts.md#turning-on-screening-needs-logan-not-done-yet)).
16. **Alerts** (Logan): pick how alerts reach you ([Runbook](../runbook/README.md#how-alerts-reach-logan-his-choice-nothing-is-sent-yet)); until then, run `select * from api.health_checks();` daily during the beta.
17. **Web app** (Logan, optional for the beta): the host and its settings are in the "Web app" section that K104 adds to `docs/agents/session-facts.md`.

## D. Builds

18. **EAS environment values** (Logan): in the `production` environment, `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` of the prod project, and `EXPO_PUBLIC_LINK_DOMAIN` once decided ([App keys](../setup/auth.md#app-keys)). Public values only.
19. **Push keys** (Logan): an APNs key and an FCM v1 service account key for each bundle ID, added with `eas credentials`, then deploy `send-push` ([Turning on push](../agents/session-facts.md#turning-on-push-needs-logan-not-done-yet)).
20. **Device checks** (Logan, or an agent on a build it can run): the iOS journeys by hand and the screen reader pass ([iOS, by hand](../testing.md#ios-by-hand), [Screen reader pass](../testing.md#screen-reader-pass)). The Android journeys run in the `smoke` workflow ([Device tests](../testing.md#device-tests)).
21. **Build** (Logan): `cd apps/mobile && eas build --profile production --platform all`. On the first iOS build EAS asks you to sign in to Apple and makes the signing certificate and profile; on the first Android build it makes the upload keystore and keeps it. Version numbers are kept by EAS (`appVersionSource: remote`, `autoIncrement`).
22. **Export compliance** (Logan): App Store Connect asks whether the build uses encryption. The app uses only the system's HTTPS [verify the answer that fits]. Once you know the answer, an agent can set `ios.config.usesNonExemptEncryption` in `app.config.ts` so the question isn't asked for every build [verify].

## E. Upload

23. **App Store Connect record and `ascAppId`** (Logan, then an agent). The first `eas submit --platform ios` creates the app in App Store Connect if it doesn't exist. Afterwards, find its Apple ID (App Store Connect, the app, App Information, General Information, Apple ID) and give it to an agent to add as `submit.production.ios.ascAppId` in `apps/mobile/eas.json`. The repo holds no invented value; with the ID set, `eas submit` skips the app-creation step and can run without prompts.
24. **Google service account key** (Logan). Expo Submit needs one to upload to Play. Create it (Expo's guide: expo.fyi/creating-google-service-account) and upload it with `eas credentials --platform android` (production, Google Service Account), or in the Expo dashboard under Credentials. The key stays on Expo, never in the repo.
25. **Submit** (Logan): `eas submit --platform ios --profile production` and `eas submit --platform android --profile production` (or `eas build ... --auto-submit`). The iOS build shows in TestFlight after processing. The Android build lands as a **draft** release on the internal testing track: a first upload to an app that is still a draft in Play Console must be a draft. Open Play Console, Testing, Internal testing, check the release and roll it out. Once the app's setup tasks are done, an agent can change `releaseStatus` to `completed` so later uploads reach testers without that step.

## F. Testers

26. **TestFlight** (Logan). Internal testing is only for App Store Connect users (up to 100): use it for yourself. Founding members go in an **external** group (up to 10,000), which needs:
    - Test Information: a beta app description, what to test, and a feedback email;
    - Beta App Review: the first build added to an external group is reviewed before testers get it. Give the reviewer a way in: an invite code made for review (`node scripts/db/bootstrap.mjs invites --env prod --count 1 --max-uses 3`), and a note that they sign in with their own email and the emailed code;
    - testers added by email, or a public link (you can cap how many people join through it).

    A build stays testable for 90 days; upload a new one before then.
27. **Play internal testing** (Logan). Up to 100 testers, added by email list (Testers tab). Each tester needs a Google account, and the email you add must be that account. Copy the join link from the Testers tab. The first release can take a few hours to reach testers; later ones take minutes. Internal tests may skip Play's standard review [verify the link is ready before the app's setup tasks are done].
28. **Check the acceptance yourself** (Logan), on one iPhone and one Android phone with the store builds: install, sign up with a code, post. Send yourself a comment or a message from a second account and check the push arrives and opens the right screen ([Turning on push](../agents/session-facts.md#turning-on-push-needs-logan-not-done-yet), step 6). Check that Jou Jòrdi's posts and the Nouzòt directory show.
29. **Codes and the how-to-join note** (Logan). Make one code per person on prod (`node scripts/db/bootstrap.mjs invites --env prod --count <n>`); the codes are printed once, so keep them right away. Copy `docs/beta/tester-guide.md` into the email, replace `<TestFlight link>` and `<Google Play link>` with the real links, and send each person their own code with the note, from your own email. Keep the links and codes out of the repo. Add their Google account emails to the Play testers list and their emails to the TestFlight group first.
30. **Feedback** (Logan, agents help). Read replies to the invite emails, TestFlight feedback (App Store Connect, TestFlight, Feedback) and GitHub issues labelled `beta`. Agents turn reports into GitHub issues labelled `bug` and `beta` (`docs/agents/issue-tracker.md`), without testers' emails or other members' content.

To pause sign-ups during the beta, see [Pausing sign-ups](../runbook/pause-sign-ups.md).

Sources: [Expo: Submit with eas.json](https://docs.expo.dev/submit/eas-json/), [Expo: eas.json reference, Expo Submit](https://docs.expo.dev/eas/json/), [Expo: Submit to the Google Play Store](https://docs.expo.dev/submit/android/), [Expo: Submit to the Apple App Store](https://docs.expo.dev/submit/ios/), [Apple: TestFlight overview](https://developer.apple.com/help/app-store-connect/test-a-beta-version/overview-of-testflight/), [Google: Set up an open, closed or internal test](https://support.google.com/googleplay/android-developer/answer/9845334).

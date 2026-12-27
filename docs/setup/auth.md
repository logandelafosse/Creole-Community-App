# Sign-in setup on a hosted Supabase project

Agents build and test sign-in against fakes and a local database. These steps
need the owner's accounts and are done by hand on each hosted project (dev and
prod). Nothing here is applied by CI.

## Google (K27)

1. In Google Cloud, create OAuth clients: one Web client, plus iOS and Android
   clients for the bundle IDs in `apps/mobile/app.config.ts`.
2. In Supabase, Authentication > Providers > Google: turn it on and paste the
   Web client's ID and secret.

## Apple (K27)

1. In the Apple Developer account, turn on Sign in with Apple for both bundle
   IDs and create a Services ID and a key for the web and Android flow.
2. In Supabase, Authentication > Providers > Apple: turn it on, add the bundle
   IDs and the Services ID as client IDs, and paste the key.
3. Token revocation on account deletion (App Store guideline 5.1.1(v)): the
   Apple function secrets in `docs/agents/session-facts.md`, "Turning on Apple
   token revocation".

## Email code (K28)

1. Authentication > Providers > Email: turn it on, leave "Confirm email" on.
   The dashboard can't turn passwords off while the code is on; a trigger on
   `auth.users` (migration 0140) keeps the password column empty instead.
2. Set the email OTP expiry to 3600 seconds and the OTP length to 6. The app
   tells an expired code from a wrong one by that one-hour lifetime
   (`EMAIL_CODE_TTL_SECONDS` in `packages/identity/src/emailCode.ts`).
3. Authentication > Email Templates: put `supabase/templates/email-code.html`
   in both "Magic Link" and "Confirm signup", with the subject
   "Your Nouzòt sign-in code".
4. Production: set up custom SMTP (Supabase's built-in sender is limited to a
   few emails an hour and is not for real users).

## Store age signals (K29)

1. Apple Developer account: turn on the Declared Age Range capability for both
   bundle IDs (the app config already asks for the
   `com.apple.developer.declared-age-range` entitlement). EAS turns on Sign in
   with Apple and Push Notifications by itself, but not this one, and without it
   the iOS build fails at signing. Needs Xcode 26 or later on the EAS build
   image.
2. Google Play Console: check whether the app needs to be enrolled for the
   Play Age Signals API. Debug builds can fake signals for testing.
3. K109 checks both signals on production builds.

## Redirect URLs (K27)

Authentication > URL Configuration > Redirect URLs:

- `nouzot://auth/callback`
- `nouzot-dev://auth/callback`
- the web app's origin
- dev project only: `exp://**`, so Google and Apple sign-in can return to
  Expo Go (`docs/setup/local.md`, "Run it in Expo Go"). In Expo Go, Apple uses
  the web flow (the Services ID above), never the iPhone sheet.

## App keys

`npm run setup:keys` sets `EXPO_PUBLIC_SUPABASE_URL` and
`EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in each EAS environment
(`docs/deployment.md`, "Switch between dev and live"). A build without them shows "Sign-in isn't set up in this
build yet."

## Turning a method off

`identity.sign_in_methods.enabled` hides a method's button without a release.

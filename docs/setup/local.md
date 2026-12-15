# Run the app against a local database

This starts Supabase on your own computer, with every migration applied and a
test invite code, so you can sign up in the app the way a real member would.
Nothing here touches the hosted projects. Without Docker, `EXPO_PUBLIC_FAKE_ACCOUNT=1 npm run web -w @kv/mobile` shows the same screens with a stand-in account (code `000000`, invite `TEST-INVITE`).

## What you need

- Node 22 (`.nvmrc`) and a clone of this repo with `npm ci` run once.
- Docker Desktop (or another Docker engine), running.

The scripts download the Supabase CLI version that CI uses (`npx supabase@2.122.1`),
so you don't need to install it.

## Start it

```sh
npm run local:start
```

The first start downloads the Supabase images and takes a few minutes. It
applies `supabase/migrations/`, then `supabase/seed.sql`, and writes
`apps/mobile/.env.local` so the app uses the local stack.

## Try it in a browser

```sh
npm run web -w @kv/mobile
```

1. Pick a language, then "Continue with email".
2. Enter any email address, for example `me@example.com`.
3. Open http://127.0.0.1:54324 (the local mail catcher) and copy the six-digit code.
4. Give a birth month and year at least 18 years ago.
5. Use the invite code `LOCAL-INVITE`.
6. Accept the community rules. You're on the home screen.

Google and Apple buttons are hidden locally; they need the hosted setup in
`docs/setup/auth.md`.

## On a simulator, emulator or phone

- iOS simulator: `cd apps/mobile && npx expo run:ios` (uses 127.0.0.1 as written).
- Android emulator: `npm run local:env -- --host 10.0.2.2`, then
  `cd apps/mobile && npx expo run:android`.
- A phone on the same Wi-Fi: `npm run local:env -- --host <your computer's IP>`,
  then build to the phone with `npx expo run:ios --device` or
  `npx expo run:android --device`.

Restart the app's dev server after changing `.env.local`.

## Other commands

- `npm run local:reset`: wipe the local database and re-apply migrations and the seed.
- `npm run local:stop`: stop the stack (your data is kept until a reset).
- Database admin screen: http://127.0.0.1:54323.
- Delete `apps/mobile/.env.local` to go back to a build with no backend.

## Checked in CI

Job `local-stack` (`.github/workflows/local-stack.yml`) starts this stack and
signs up an account end to end with `tools/local/e2e.mjs` whenever the config,
seed, migrations or these scripts change.

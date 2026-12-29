# Run the app against a local database

This starts Supabase on your own computer, with every migration applied and a
test invite code, so you can sign up in the app the way a real member would.
Nothing here touches the hosted projects. Without Docker, `EXPO_PUBLIC_FAKE_ACCOUNT=1 npm run web -w @kv/mobile` shows the same screens with a stand-in account (code `000000`, invite `TEST-INVITE`).
To try the app on your own phone with no build at all, see [Run it in Expo Go](#run-it-in-expo-go).

## What you need

- Node 22.13+, 24.3+ or 26 (CI uses 22, from `.nvmrc`) and a clone of this repo with `npm ci` run once.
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

## Use it like a member, from the command line

`npm run member` is for trying the app without a hand on the mouse. It starts the same local stack,
with the server functions and timed jobs too, and the web app in a phone-sized browser. Five people are
signed up, among them a moderator and an admin.

```sh
npm run member -- start
npm run member -- ann open /home
npm run member -- ann tap "#home-write"
npm run member -- stop
```

`npm run member` alone prints every command. The map of what to try is
`.agents/skills/verify-app/features/README.md`. It needs Docker, and a browser from
`npx playwright install chromium`. It never uses a hosted project, whatever your shell or env files say.

`start` adds the checkout's new migrations to the database. Use `start --fresh` for an empty one, and
whenever you changed a migration that was already there. `stop` ends what `start` started: a stack that
was running before goes on.

### In a cloud session

- If Docker isn't running, start it: `(setsid dockerd > /tmp/dockerd.log 2>&1 &)`.
- If an image is refused with "Data limit exceeded", take the same images from Docker Hub: set
  `SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io`.
- If Playwright's browser can't be downloaded, use the one from npm:
  `npm install --prefix /tmp/chromium-npm @sparticuz/chromium@158.0.1`. In that folder,
  `node --input-type=module -e 'import c from "@sparticuz/chromium"; console.log(await c.executablePath())'`
  unpacks it and prints where. Set `CHROMIUM_PATH` to that path.
- Where `NODE_EXTRA_CA_CERTS` names a certificate that the functions need too, `start` puts it into this
  machine's copy of their image, and says so. `docker rmi` and a new `start` fetch the original again.

## On a simulator, emulator or phone

- iOS simulator: `cd apps/mobile && npx expo run:ios` (uses 127.0.0.1 as written).
- Android emulator: `npm run local:env -- --host 10.0.2.2`, then
  `cd apps/mobile && npx expo run:android`.
- A phone on the same Wi-Fi: `npm run local:env -- --host <your computer's IP>`,
  then build to the phone with `npx expo run:ios --device` or
  `npx expo run:android --device`.

Restart the app's dev server after changing `.env.local`.

## Run it in Expo Go

The quickest way to try the app on a phone: no build, no Apple or Google
developer account, no Docker. The app runs inside Expo's free Expo Go app with
a stand-in account that keeps sample data in memory.

1. On the phone, install Expo Go from the App Store or Google Play. The store
   app runs one SDK, the newest; this project is on SDK 58. If Expo Go says
   the project is incompatible, the store app has moved on and the project
   needs an SDK upgrade first.
2. On your computer: Node 22.13+, 24.3+ or 26 (CI uses 22), then clone and install once:

   ```sh
   git clone https://github.com/logandelafosse/Creole-Community-App.git
   cd Creole-Community-App
   npm ci
   ```

3. Start the dev server for Expo Go:

   ```sh
   cd apps/mobile
   EXPO_PUBLIC_FAKE_ACCOUNT=1 npx expo start --go
   ```

   `--go` matters: the project has `expo-dev-client`, so plain `npx expo start`
   would wait for a development build instead (press `s` in the terminal to
   switch to Expo Go). On Windows PowerShell, run
   `$env:EXPO_PUBLIC_FAKE_ACCOUNT=1` first, then `npx expo start --go`.
   If the terminal asks you to log in to Expo, choose "Proceed anonymously":
   you don't need an account.
4. Scan the QR code: with the Camera app on iPhone, with Expo Go's own scanner
   on Android. The phone and computer must be on the same Wi-Fi; if the phone
   can't connect (guest or office Wi-Fi), stop the server and start it again
   with `--tunnel` added.
5. Pick a language, "Continue with email", any email address, code `000000`,
   any birth month and year at least 18 years ago, invite code `TEST-INVITE`,
   then accept the rules. The email `member@example.com` signs in as Sample
   Member instead, already through the gate.

Edits to the code show on the phone as soon as you save. Restart the server
after changing an `EXPO_PUBLIC_*` value.

### Against a real database

- Your local stack (Docker): `npm run local:env -- --host <your computer's IP>`
  writes `apps/mobile/.env.local`; then `cd apps/mobile && npx expo start --go`
  without the fake account flag, and follow "Try it in a browser" above for
  the code (mail catcher at `http://<your computer's IP>:54324`).
- The hosted dev project: `npm run dev`, after `npm run setup:keys` once
  (`docs/deployment.md`, "Switch between dev and live"). It needs the project's
  key, which only the owner has. The email code works as set up in
  `docs/setup/auth.md`. Google and Apple also need `exp://**` in the dev
  project's redirect URLs (`docs/setup/auth.md`), because in Expo Go a sign-in
  returns to an `exp://` address, not the app's own scheme. Never add it to
  prod.

### What Expo Go can't do

Expo Go has only the native code Expo ships in it, so a few things behave
differently there. Everything else (feed, posts, comments, groups, pages,
messages, events, profile photos, settings) works as in a development build.

| Feature | In Expo Go |
| --- | --- |
| Push notifications | Off. Expo Go has no remote push on Android since SDK 53, and its tokens would be Expo Go's, so the app never asks for push there. The in-app notification list works. Expo Go prints a warning about `expo-notifications` at start; ignore it. |
| Add to calendar | Opens Google Calendar's new-event page in the browser: Expo Go has no calendar module. |
| Sign in with Apple | Uses Apple's web sign-in in a browser window, not the iPhone's Apple sheet (the sheet's token would name Expo Go, not this app). Needs the dev project setup above. |
| Store age signal | Expect unknown: Expo Go may not have the age module, and doesn't carry the app's age-range entitlement. The app checks for the module first and reads any failure as unknown, so the birth month and year decide alone, as on web. |
| Share links and `nouzot-dev://` links | Don't open the app; links into Expo Go are `exp://` addresses. Shared links still open the right screen in a development or store build. |
| App name, icon, permission texts | Expo Go's own, not this app's. |

Test these in a development build (`npx expo run:ios` / `run:android`, or the
EAS `development` profile) before a release. `tools/__tests__/expo-go.test.js`
keeps every native module the app uses in Expo Go at Expo Go's version
([testing](../testing.md#expo-go)).

## Other commands

- `npm run local:reset`: wipe the local database and re-apply migrations and the seed.
- `npm run local:stop`: stop the stack (your data is kept until a reset).
- Database admin screen: http://127.0.0.1:54323.
- Delete `apps/mobile/.env.local` to go back to a build with no backend.

## Checked in CI

Job `local-stack` (`.github/workflows/local-stack.yml`) starts this stack and
signs up an account end to end with `tools/local/e2e.mjs` whenever the config,
seed, migrations, photo code or these scripts change. It then builds the web app
against the stack and runs `tools/local/photos.mjs`: posts with photos, a file
that is no picture, a dropped connection, and a page claim with proof. Before
that, `tools/local/robots.mjs` runs the robot check: whole, and with Home,
blocking, comments, photos, events, reports and joining broken on purpose, one at a time.

# Getting started

This document helps you run the Nouzòt app on your own computer and make a first change. You don't need access to any hosted project.

## Choose how to run it

There are three ways to run the app. Start with the first one.

| Way | What you need | Good for |
| --- | --- | --- |
| [Sample data in a browser](#sample-data-in-a-browser) | Node.js | Screens, text, and most client code |
| [Sample data on a phone](#sample-data-on-a-phone) | Node.js, and the Expo Go app | Checking how something feels on a phone |
| [A local database](#a-local-database) | Node.js and Docker | Anything that touches the database, and the real sign-up |

With sample data, a stand-in account replaces Supabase. It keeps everything in memory and answers only the calls that the app's tests and sample screens need, so some actions are refused.

## Before you begin

1. Install [Node.js](https://nodejs.org/) 22.13 or later in the 22 series, 24.3 or later in the 24 series, or 26. CI uses the version in `.nvmrc`, which is 22.
2. Clone the repository and install its packages, as in step 1 of the [quick start](../README.md#quick-start).

   Use `npm ci`, not `npm install`. Different npm versions write `package-lock.json` differently, and `npm ci` leaves the file as it is.

3. If you want a local database, install [Docker Desktop](https://www.docker.com/products/docker-desktop/) or another Docker engine, and start it.

## Sample data in a browser

Follow the [quick start](../README.md#quick-start) in the README.

## Sample data on a phone

Expo Go is a free app that runs the project on your phone without a build. Your phone and computer must be on the same Wi-Fi network.

1. Install Expo Go from the App Store or Google Play.
2. From the repository's root folder, start the development server:

   ```sh
   cd apps/mobile
   EXPO_PUBLIC_FAKE_ACCOUNT=1 npx expo start --go
   ```

   In Windows PowerShell, set the variable first with `$env:EXPO_PUBLIC_FAKE_ACCOUNT=1`.

3. Scan the QR code with the Camera app on an iPhone, or with Expo Go on Android.
4. Sign up with the code `000000` and the invite code `TEST-INVITE`.

A few features work differently in Expo Go, and push notifications don't work there. For the list, and for help when the phone can't connect, see [Run it in Expo Go](setup/local.md#run-it-in-expo-go).

## A local database

This starts Supabase on your computer with every migration applied, so you can sign up the way a member does.

1. Start the local stack:

   ```sh
   npm run local:start
   ```

   The first start downloads the Supabase images, which takes a few minutes. The command also writes `apps/mobile/.env.local`, which points the app at the local stack.

2. Start the app:

   ```sh
   npm run web -w @kv/mobile
   ```

3. Choose a language, and then sign in with any email address, such as `me@example.com`.
4. To get the six-digit code, open `http://127.0.0.1:54324`. The local stack catches every email there instead of sending it.
5. Finish signing up with the invite code `LOCAL-INVITE`.

The local database starts with a few pages and groups, and no posts.

`npm run local:start` doesn't run the Edge Functions (`npm run member -- start` does, see [Local app](setup/local.md#use-it-like-a-member-from-the-command-line)). Without them, notifications, link previews, content screening, feedback, outside feeds, photo cleanup, and account erasure don't work. To work on a function, run its tests. See [Edge Function tests](testing.md#edge-function-tests).

The following commands manage the local stack:

| Command | What it does |
| --- | --- |
| `npm run local:stop` | Stops the stack and keeps your data |
| `npm run local:reset` | Erases the local database, and then applies the migrations and seed data again |
| `npm run local:env -- --host <address>` | Points the app at another address, for an emulator or a phone |

To browse the local database, open `http://127.0.0.1:54323`. For simulators, emulators, and phones, see [Run the app against a local database](setup/local.md).

## Make a first change

This change edits one line of text, and shows where text lives and how checks run.

1. Run the app with sample data in a browser.
2. In `packages/catalogs/en.json`, find `Sign in to join the Creole community.` and change it.
3. Reload the page and go to the sign-in screen. Your text appears.
4. Run the checks on the files you changed:

   ```sh
   npm run pr-ready -- --changed
   ```

5. Undo the change:

   ```sh
   git restore packages/catalogs/en.json
   ```

Change text only in the English catalog. For the reason, see [Language rules](contributing.md#language-rules).

## Which backend the app uses

The app picks its backend when the development server starts:

1. If `EXPO_PUBLIC_FAKE_ACCOUNT` is `1`, it uses the stand-in account.
2. Otherwise, if `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are set, it uses that Supabase project. `npm run local:start` sets them in `apps/mobile/.env.local`. `npm run dev` and `npm run live` set them for the hosted projects, and need keys that only the project owner has.
3. Otherwise, it has no backend. The app opens without sign-in, and its screens have no data.

After you change one of these settings, restart the development server.

## Solve common problems

**`npm run local:start` can't connect to Docker.** Start Docker, wait until it's ready, and run the command again.

**The app still shows sample data, or still uses the local stack.** Stop the development server, check the settings in the previous section, and start it again.

**Expo Go says that the project is incompatible.** The store version of Expo Go supports one Expo SDK at a time. This project uses SDK 58. If the store version supports a different SDK, use a browser instead.

## What's next

- Learn how the parts fit together in [Architecture](architecture.md).
- Read what a pull request needs in [Contributing](contributing.md).

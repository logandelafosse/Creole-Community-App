# Nouzòt: a Louisiana Creole community app

Nouzòt is a community app for Louisiana Creole people and Kouri-Vini learners. Members share posts, join groups, message each other, find events, read news headlines, and browse learning resources.

One Expo codebase builds the app for iOS, Android, and the web. The backend is Supabase.

> **Note:** The name Nouzòt appears twice in this repository. It's the name of this app, and it's also the name of the learning-resource catalog at nouzot.app, which the app imports from. These docs call the second one *the Nouzòt catalog*.

## Project status

The app isn't released. You can run all of it on your own computer. The hosted projects aren't open to members, and several outside services are built but not turned on. For the state of each service, see [Integration status](docs/integrations.md#integration-status).

## How the system fits together

The app reads and writes through one Postgres schema, `api`. The database holds the rules, such as who can see a post. Edge Functions run only where a secret or an outside call is needed.

```mermaid
flowchart LR
  app["Expo app<br/>iOS, Android, web"]

  subgraph supabase["Supabase"]
    auth["Auth"]
    api["api schema<br/>views and functions"]
    modules["Module schemas<br/>tables and rules"]
    files["Storage"]
    live["Realtime"]
    functions["Edge Functions"]
  end

  outside["Outside services<br/>push, screening, feeds, GitHub"]

  app -->|sign in| auth
  app -->|read and write| api
  app -->|photos| files
  live -->|new messages| app
  app -->|a few direct calls| functions
  api --> modules
  modules -->|scheduled jobs| functions
  modules --> live
  functions --> api
  functions --> outside
```

For details, see [Architecture](docs/architecture.md).

## Quick start

Run the app in a browser with a stand-in account and sample data. You don't need Docker, a Supabase project, or any keys.

Before you begin, install [Node.js](https://nodejs.org/) 22.13 or later in the 22 series, 24.3 or later in the 24 series, or 26. CI uses Node.js 22.

1. Clone the repository and install its packages:

   ```sh
   git clone https://github.com/logandelafosse/Creole-Community-App.git
   cd Creole-Community-App
   npm ci
   ```

2. Start the web app with the stand-in account:

   ```sh
   EXPO_PUBLIC_FAKE_ACCOUNT=1 npm run web -w @kv/mobile
   ```

   In Windows PowerShell, run `$env:EXPO_PUBLIC_FAKE_ACCOUNT=1` first, and then run `npm run web -w @kv/mobile`.

   The app opens at `http://localhost:8081`. The development server can show an error that starts with "Cannot manually set color scheme" when the page loads. Close it. The app works normally afterward.

3. Choose a language, click **Continue**, and then click **Continue with email**.
4. Enter any email address, click **Send code**, and then enter the code `000000`. The app doesn't send an email.
5. Enter any birth month, and a year at least 18 years ago.
6. Enter the invite code `TEST-INVITE`, and then accept the community rules.
7. Skip or complete the profile and suggestions steps.

The app opens on the Home tab with sample posts. To skip sign-up, enter `member@example.com` in step 4, which signs in as a sample member. The stand-in account keeps its data in memory, so if you reload the page, you sign up again. To stop the server, press Control+C.

To use a real local database, or to run the app on a phone, see [Run the app against a local database](docs/setup/local.md).

## Check your changes

Before you open a pull request, commit your work and run the main checks:

```sh
npm run pr-ready
```

A database change also needs `npm run db:test`, which uses Docker and the `psql` client. For the other checks and the rules, see [Contributing](docs/contributing.md). For what reviewers look for, see [REVIEW.md](REVIEW.md).

## Documentation

Start with these documents:

| Document | What it covers |
| --- | --- |
| [Getting started](docs/getting-started.md) | Ways to run the app, a first change, and common problems |
| [Architecture](docs/architecture.md) | The app, its packages and layers, the database, and how data moves between them |
| [Technology and code patterns](docs/patterns.md) | The technology behind each part and the patterns in its code, drawn |
| [Map of the app](docs/architecture/map.md) | Every package, Edge Function, timed job, and outside service on one page, drawn from the code |
| [Integrations](docs/integrations.md) | Each outside service: what it does, what data it receives, where its code is, and whether it's on |
| [Data and security](docs/data-and-security.md) | What's stored, who can see it, how long it's kept, and how accounts are erased |
| [Deployment](docs/deployment.md) | Environments, migrations, functions, and app builds |
| [Contributing](docs/contributing.md) | Rules, checks, and what a pull request needs |
| [Operations](docs/operations.md) | Health checks, scheduled jobs, logs, and reports |

These pages go into more detail on one subject:

- [Local setup](docs/setup/local.md) covers simulators, emulators, phones, and Expo Go.
- [Testing](docs/testing.md) lists every check, how to run it, and its CI job.
- [Runbook](docs/runbook/README.md) has the steps for when something stops.

These documents hold the project's vocabulary, scope, and decisions:

- [CONTEXT.md](CONTEXT.md) defines the terms used in the code and the app.
- [PRODUCT.md](PRODUCT.md) says who the app is for, and what version 1 includes.
- [docs/adr](docs/adr) records the design decisions and the reasons for them.
- [AGENTS.md](AGENTS.md) and [REVIEW.md](REVIEW.md) hold the rules for changes, for people and coding agents alike.

## Repository layout

The repository is one npm workspace with these folders:

| Path | Contents |
| --- | --- |
| `apps/mobile/` | The Expo app: routes, screens, and app configuration |
| `packages/` | Feature packages, the UI kit, and the string catalogs |
| `supabase/` | Database migrations, database tests, Edge Functions, and local stack settings |
| `tools/`, `scripts/` | Checks, database scripts, and release helpers |
| `.maestro/` | Device tests |
| `docs/` | Documentation |

## Language policy

The interface text is in English only. French, Kouri-Vini, and Spanish text comes only from qualified speakers, never from machine translation. If you choose one of those languages in the app, you see English text with a marker. For the reasons, see [ADR 0007](docs/adr/0007-kouri-vini-terms.md).

## License

This repository doesn't include a license yet, so default copyright rules apply to the code.

# Session facts

Names, not values. Secret values never go in the repo.

## Environments

| Environment | Supabase | App variant |
| --- | --- | --- |
| local | Container Postgres for pgTAP | Dev client |
| dev | Hosted dev project (not created yet) | Dev variant |
| prod | Hosted prod project (not created yet) | Prod variant |

## App variants and builds

`apps/mobile/app.config.ts` reads `APP_VARIANT`; local runs default to `development`. Build profiles live in `apps/mobile/eas.json`.

| EAS profile | Variant | EAS environment | Distribution | App name | Bundle ID / package |
| --- | --- | --- | --- | --- | --- |
| `development` | development | development | internal, dev client | Creole Community (Dev) | `org.creolecommunity.app.dev` |
| `preview` | development | preview | internal | Creole Community (Dev) | `org.creolecommunity.app.dev` |
| `production` | production | production | store | Creole Community | `org.creolecommunity.app` |

The dev and prod apps have different bundle IDs, schemes (`creolecommunity-dev`, `creolecommunity`) and icons (the dev icon has a red band), so they install side by side. Bundle IDs and the app name are placeholders until Logan confirms them; they can't change after the first store upload.

EAS project: not created yet. When it exists, set `EAS_PROJECT_ID` (or run `eas init`, which writes `extra.eas.projectId`).

## Client configuration (EAS environments)

- `EXPO_PUBLIC_SUPABASE_URL`
- `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
- `EXPO_PUBLIC_LINK_DOMAIN`

## Error reporting

`kernel.report(error, context)` sends only the route pattern, module and `Result` code, scrubbed of emails, tokens and keys (`packages/kernel/src/report.ts`). The provider is set in `apps/mobile/src/reporting.ts`; none is connected yet, so reports go nowhere. Reporting is off in Jest and local development. Connecting Sentry (assumed by the tech spec) needs a Sentry project, its DSN as a client setting in EAS environments, and a Sentry auth token as an EAS secret for source map upload.

## Server-only secrets (Supabase function secrets)

- Service role key
- Screening provider key
- Expo access token
- Apple sign-in revocation credentials
- Cron caller secret

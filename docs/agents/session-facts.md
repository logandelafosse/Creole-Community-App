# Session facts

Names, not values. Secret values never go in the repo.

## Environments

| Environment | Supabase | App variant |
| --- | --- | --- |
| local | Container Postgres for pgTAP | Dev client |
| dev | Hosted dev project (not created yet) | Dev variant |
| prod | Hosted prod project (not created yet) | Prod variant |

## Client configuration (EAS environments)

- `EXPO_PUBLIC_SUPABASE_URL`
- `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
- `EXPO_PUBLIC_LINK_DOMAIN`

## Server-only secrets (Supabase function secrets)

- Service role key
- Screening provider key
- Expo access token
- Apple sign-in revocation credentials
- Cron caller secret

---
name: add-migration
description: Use for any database change. One new migration file with the table, the RPC, the api view, a pgTAP test, and regenerated types.
---

# Add a migration

1. Never edit an existing migration. Add a new file in `supabase/migrations/` with the next timestamp.
2. Tables go in the module's private schema, with RLS on.
3. Writes: a module function, `security definer`, `set search_path = ''`, execute revoked from `public` and `anon`, granted to `authenticated`. It calls `moderation.admit` first and `kernel.emit` for each state change, and reads the caller from `auth.uid()`.
4. A thin RPC in `api` calls the module function. Reads: a `security_invoker` view in `api`.
5. Add a pgTAP test in `supabase/tests/` for the allowed path and every refused path.
6. Run `npm run types:gen` and commit `database.types.ts` and `docs/security/access-rules.md` with the migration. Do not edit them by hand. Read what changed on that page: it says who can now see or do what.

## Before reporting done

Run `npm run db:test` and `npm run pr-ready`. The structural invariant tests pass without a new exemption, or the exemption has a reason and a person's review.

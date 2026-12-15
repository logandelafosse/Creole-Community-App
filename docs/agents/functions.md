# Edge Functions

Edge Functions exist only where a secret or an outside call is needed. They hold no rules: a function shapes input and output and may end by calling one RPC. Rules live in the database.

## Layout

```
supabase/functions/
  deno.json              imports (pinned), compiler and lint options
  _shared/               caller check, serve(), service client, logs, catalog, Result
  <name>/
    handler.ts           pure: spec (name, callers, parse, handle) and the adapter interface
    adapter.ts           outside calls: makeAdapter() wraps the clock, the one RPC, a provider
    index.ts             serve(spec, makeDeps), nothing else
    handler_test.ts      handler tests with a fake adapter
```

Folders starting with `_` are not functions (Supabase skips them when deploying).

## Rules

- `spec.callers` names who may call: `cron` (header `x-kv-cron-secret` matches `KV_CRON_SECRET`), `service` (bearer token is the service-role key), or `member` (bearer token is a member JWT, checked with Supabase Auth). `serve()` runs the check before parsing the body.
- Deploy with JWT verification off at the gateway (`--no-verify-jwt`), because cron calls carry no JWT. The caller check above is the gate.
- `handler.ts` never reads secrets, calls `fetch`, or imports `_shared/service.ts` or supabase-js. `_shared/functions_test.ts` fails the build otherwise, and fails any function without callers, an `adapter.ts`, or the `serve(spec, ...)` entry.
- Return a `Result`; never throw for an expected failure. `serve()` maps codes to HTTP statuses (`statusFor`), with domain codes from an RPC's `kv:<code>` as 422. A throw becomes 500 `unknown` and an `error` log line.
- Log with `makeLogger(spec.name)`: one JSON line per event, IDs and codes only, never content. Fields named like secrets are redacted.
- Text a function sends (push, email) comes from the string catalog through `_shared/catalog.ts`, never from the function.
- Secret names are in `docs/agents/session-facts.md`; values never appear in the repo or logs.

## Checks

The `functions` CI job runs, in `supabase/functions`: `deno lint`, `deno check` on every `.ts` file, and `deno test --allow-read=.`. Imports are pinned in `deno.json`; there is no lockfile yet (`"lock": false`); add one from a machine that runs Deno.

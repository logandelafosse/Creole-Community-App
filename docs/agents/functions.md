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

## Outbox dispatcher (`dispatch-events`)

`kernel.emit()` writes events to `kernel.domain_events` in the writer's transaction. Each minute pg_cron runs `kernel.dispatch_tick()`, which posts to `dispatch-events` with the cron secret. The function records a `kernel.job_runs` row, claims a batch with `api.outbox_claim` (rows are leased with `for update skip locked`, so two runs never share a row), calls every route for each event, then calls `api.outbox_delivered` or `api.outbox_failed`.

- Routes are in `dispatch-events/handler.ts` (`ROUTES`); their calls are in `adapter.ts` (`ROUTE_IMPLS`). Every event goes to `notifications.deliver`; `post.published`, `post.edited` and `comment.created` also go to `screen-content`. Both are no-ops until K71 and the screening work attach them. Routes must be idempotent: delivery is at least once.
- A failure retries after `kernel.dispatch_backoff_seconds` × 2^(attempts − 1), at most an hour. After `kernel.dispatch_max_attempts` the row is parked and logged as `event_parked`. Batch size is `kernel.dispatch_batch`, the lease `kernel.dispatch_lease_seconds`.
- Outbox health in one query: `select * from api.outbox_status()` (lag in seconds, pending, parked).
- The tick does nothing until two Vault secrets exist in the project: `kv_functions_url` (the project's functions base URL) and `kv_cron_secret` (same value as the `KV_CRON_SECRET` function secret). See `docs/agents/session-facts.md`.

## Media cleanup (`media-cleanup`)

Each day at 09:30 UTC pg_cron runs `media.cleanup_tick()`, which posts to `media-cleanup` with the cron secret (same Vault secrets as the dispatcher). The function lists uploads older than `media.orphan_grace_hours` that no column in `media.referrers` refers to (`api.media_orphans`), deletes their files from Storage, then forgets those records (`api.media_forget`). A failed delete keeps the record for the next run.

- A module that stores media ids adds its column to `media.referrers` in its migration, or cleanup deletes photos it still shows.

## Link previews (`unfurl-link`)

A member's app calls `unfurl-link` with a link (kernel `client.invoke`, used by `unfurlLink` in `@kv/content`). The function first calls `api.request_link_preview` with the member's own token (`memberClient` in `_shared/service.ts`; `serve()` hands `makeDeps` the request for this), which runs `admit('unfurl')` and returns a fresh cached preview or a miss with the fetch limits from `kernel.config` (`content.unfurl_timeout_ms`, `content.unfurl_max_bytes`, `content.unfurl_max_redirects`; cache time `content.link_preview_ttl_hours`). On a miss it fetches the page and stores the title, image and site name with `api.save_link_preview` (service only), which cleans the text again.

- Only `http`/`https` links on default ports without credentials. Every host is resolved (A and AAAA) and refused if any address is loopback, private, CGNAT, link-local (cloud metadata), unique-local, multicast, reserved, or an IPv4 address carried in IPv6; `localhost`, `.local`, `.internal` and single-label names are refused without DNS. Redirects are followed by hand, at most the configured number, and each hop is checked again.
- DNS that finds no records gives no preview; any other lookup failure refuses the link, and a lookup cut off by the deadline is a `timeout`.
- Images are kept only as `https` links whose host passes the same checks (without DNS); the app drops any other image too.
- Only the page's `<head>`, or its first 64 KB if smaller, is read, in one forward pass that stops at the first unclosed tag.
- One deadline covers DNS, every hop and the body. A page over the byte limit, not HTML, or not 2xx gives no preview; the app then sends the post without one.
- Known gap: the fetch resolves the host again after the check, so a host that changes its DNS answer between the two (DNS rebinding) is not caught. Deno's `fetch` can't be pinned to the checked address.
  - Planned mitigation, once a hosted project exists: send the fetch through an egress proxy (`Deno.createHttpClient({ proxy })`) that does its own address checks on the connection it actually opens. Not built yet.
- Tests never touch the network: `handler_test.ts` injects a fake resolver and fetch. Deploy with `--allow-net` (the default for Supabase functions); `SUPABASE_ANON_KEY` is set by Supabase in every function.

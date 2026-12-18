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

- Routes are in `dispatch-events/handler.ts` (`ROUTES`); their calls are in `adapter.ts` (`makeRoutes`). Every event goes to `notifications.deliver`, which calls `api.deliver_notifications` with the event id (the database picks who is told and records each event once); `post.published`, `post.edited` and `comment.created` also go to `screen-content`, which the dispatcher calls as the server (`_shared/invoke.ts`) with the event type and payload. It waits `moderation.screening_timeout_ms` (read once per run with `api.screening_timeout_ms`) plus 7 seconds. A route that fails fails the event, which is retried. Routes must be idempotent: delivery is at least once.
- A run guards its time, since an edge function may run about 150 seconds: it takes no new event after 100 seconds (the rest are handed back with `api.outbox_release`, which drops their lease and takes back the attempt their claim counted, so the next run takes them; if that call fails they go out once `kernel.dispatch_lease_seconds` ends), and marks delivered rows every 20 events rather than only at the end. After a route fails with an outage (`timeout`, `network`, `provider_unavailable`, `provider_config` or an HTTP 5xx), later events in the run skip that route and fail with `circuit_open`, so they wait for their normal retry.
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

## Screening (`screen-content`)

`screen-content` (callers: `service`, `cron`) screens one post or comment per `post.published`, `post.edited` or `comment.created` event. It asks `api.screening_subject` for the text and its hash, sends the text to the provider, and stores the answer with `api.record_screening` (service only). No row comes back when there is nothing to send: the subject is gone (deleted or missing), has no text (photos or a link only, or a source's subject post: recorded as skipped), or its text already has an answer (that answer is applied again, which releases a post held again by a language-only edit or an edit back to earlier text, or puts held content in front of a moderator). The database decides the rest (`0024_moderation_screening.sql`):

- **Flag** (only the provider's own `flagged` verdict; category names alone never hide): the subject is hidden through `moderation.hidden_subjects` and its `set_hidden_fn`, a case opens or gets the new evidence, and `content.hidden` goes to the author.
- **Pass**: marked passed. Content held only for the low trust tier (`hold_reason = 'held_for_review'`) is released and its publish event goes out again with state `published`, unless the author is suspended at that moment: then it stays held and a case opens. A word-filter hold (`held_term`) always waits for a moderator.
- **Skip**: no text (photos or a link only), or text the provider refuses outright (HTTP 413, or a 400 whose error names the input; logged as `screening_provider_rejected` with the status only). Never a pass. Any other 400 is treated like a refused key below.
- Held content gets a case (or joins the open one) after every answer but an error, also when an answer is applied again: a skip, a flag, or a pass that may not release it. So content held again after an earlier skip, or still held after its case closed, never waits without one.
- **Error**: an outage. `error` is stored (visibility unchanged), the function fails, and the dispatcher retries with backoff. A 401 or 403 from the provider, or a 400 that doesn't blame the input, is logged as `screening_provider_config` (error level) and treated as an outage: it will fail until someone fixes the key or the request.
- A result names the hash of the text it screened; one for text the subject no longer has is ignored (`stale`). A new answer for a text emits `screening.completed`; an answer applied again (the same text screened before) emits nothing. Messages are never screened: only types in `moderation.screening_types` are.

Sweep: every 15 minutes pg_cron runs `moderation.screening_sweep_tick()`, which posts `{"sweep": true}` to `screen-content` with the cron secret (same Vault secrets as the dispatcher; it does nothing until they exist) and waits up to 120 seconds for the reply, as long as a sweep may run. The sweep reads `api.screening_backlog` (posts and comments still `pending` or `error` past `moderation.screening_sweep_after_minutes`, at most `moderation.screening_sweep_batch`, longest untried first: by the later of the last attempt and the last write, and a repeated error counts as an attempt, so items that keep failing go to the back) and screens each through the same path. It stops taking subjects after 100 seconds and at the first outage, leaving the rest for the next sweep. This covers events parked after a long outage and everything written while screening was off.

- Provider: an OpenAI-moderation-style endpoint in `adapter.ts`, used only when the function secret `KV_SCREENING_API_KEY` is set. Without it screening is off: nothing is sent or stored, the sweep does nothing, published content stays published, and held content waits for a moderator. The time limit is `moderation.screening_timeout_ms`, kept between 1 and 20 seconds.
- Before the key is ever set, the owner must confirm the provider and update the privacy notice (post and comment text goes to the provider). No provider covers Kouri-Vini, and French coverage is unverified: screening adds to the word filter and reports; it is not a guarantee.
- Tests use a fake adapter and a fake `fetch`; none calls the provider.

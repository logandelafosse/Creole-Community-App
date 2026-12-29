# Technology and code patterns

This document shows how the Nouzòt app does what [Architecture](architecture.md) describes: the technology behind each part, and the code patterns that you meet when you change it. Read [Architecture](architecture.md) first.

Each section has a drawing, the patterns in it, and the files to open. For the outside services, see [Integrations](integrations.md). For the reasons behind the patterns, see the [design decisions](adr).

## The technology

The app is TypeScript from end to end, except for the database, which is SQL and PL/pgSQL.

<!-- Drawn from: ts packages/kernel/src/supabase.ts createClient. Compared: 333a9f83 -->

```mermaid
flowchart TD
  subgraph phone["Phone or browser"]
    screens["Screens<br/>Expo Router, React Native,<br/>NativeWind"]
    packages["Feature packages<br/>TypeScript, React hooks"]
    client["Client in @kv/kernel<br/>wraps supabase-js"]
    screens --> packages --> client
  end
  subgraph supabase["Supabase"]
    rest["Data API<br/>PostgREST"]
    services["Auth, Storage,<br/>Realtime"]
    deno["Edge Functions<br/>Deno"]
    postgres["Postgres<br/>RLS, PL/pgSQL, pg_cron,<br/>pg_net, Vault"]
  end
  client --> rest & services & deno
  deno --> rest & services
  rest & services --> postgres
```

| Technology | What it does here |
| --- | --- |
| [Expo](https://docs.expo.dev/) and React Native | One code base for iOS, Android, and the web |
| Expo Router | Turns the files in `apps/mobile/app/` into screens |
| NativeWind | Styles components with the design tokens in `packages/ui/tailwind.config.js` |
| supabase-js | Talks to every part of Supabase. In the app, only `packages/kernel/src/supabase.ts` imports it. The Edge Functions and some test tools do too |
| PostgREST | Turns the views and functions of the `api` schema into HTTP calls |
| Postgres | Holds the data and the rules |
| `pg_cron`, `pg_net`, and Vault | Start work on a schedule, call an Edge Function over HTTP, and keep the secret for that call |
| Deno | Runs the Edge Functions |
| Jest, pgTAP, and Deno's test runner | Test the client, the database, and the functions |

**Patterns**

- **One typed client.** The client offers `rpc`, `view`, `invoke`, `auth`, `storage`, and `realtime`, and nothing that writes to a table. Its types come from the database, in `packages/kernel/src/database.types.ts`.
- **Errors are values.** `rpc`, `view`, `invoke`, uploads, and signed links return a `Result` instead of throwing. The code that a database function raises as `kv:<code>` arrives as `code`.
- **What differs is passed in.** The app gives the client its storage, so the same client keeps the session in the secure store on a phone and in `localStorage` in a browser. Tests pass a stand-in for `fetch`.

**Start in** `packages/kernel/src/supabase.ts`, `packages/kernel/src/result.ts`, and `apps/mobile/src/session.ts`.

## Patterns that every part uses

### A write that can be repeated

A form sends a post, a comment, a message, an event, or a group this way.

<!-- Drawn from: ts packages/kernel/src/sendKey.ts SendKey; sql api.create_post; sql kernel.first_result; sql kernel.keep_result; sql content.create_post. Compared: f5e07c40 -->

```mermaid
sequenceDiagram
  participant F as Form,<br/>with SendKey
  participant A as api.create_post
  participant R as kernel.<br/>request_keys

  F->>A: rpc, with a key<br/>made on the phone
  A->>A: auth.uid()
  A->>R: first_result:<br/>seen this key?
  alt The key is new
    Note over A: content.create_post:<br/>admit, insert, emit
    A->>R: keep_result
  else It was done before
    R-->>A: The first answer
  end
  A-->>F: Result
```

**Patterns**

- **Idempotency key.** After a lost answer, the form sends the same content with the same key, and the database answers with the first result. The key's row holds a hash of the input, so the same key with other content is refused. Keys are kept for 7 days.
- **Thin wrapper.** The function in `api` finds the caller and handles the key. The function in the module's own schema holds the rules.
- **Privileges of the owner.** The write functions in `api` that members call are `security definer`, so members need no rights on the tables. Each one sets an empty `search_path`, so its code names the schema of every table and function.
- **Guard first.** `moderation.require(moderation.admit(...))` raises the refusal before anything is saved.
- **One transaction.** The row, its event, and the kept answer are saved together or not at all.

**Start in** `packages/kernel/src/sendKey.ts` and `supabase/migrations/0150_repeat_sends_once.sql`. For a template, see [SQL conventions](agents/sql.md).

### Requests that finish late

New hooks and screens make their requests through a `RequestGate`. Some older ones, and the shared stores, keep a counter of their own.

<!-- Drawn from: ts packages/kernel/src/requests.ts RequestGate. Compared: 78753cc5 -->

```mermaid
flowchart TD
  ask["A hook asks for something"] -->|latest| latest["The newest call<br/>for this key wins"]
  ask -->|shared| shared["Callers share<br/>the request<br/>that is running"]
  ask -->|serial| serial["One at a time,<br/>only the last waits"]
  latest & serial --> open["Is the screen still open,<br/>for the same account?"]
  open -->|yes| apply["The result is applied"]
  open -->|no| drop["The result is dropped"]
```

**Pattern: epoch counter.** The gate counts up when the screen closes or the account changes. A result that was asked for under an older number is dropped. With `shared`, the caller gets the promise itself and applies the result with `latest` or `serial`.

**Start in** `packages/kernel/src/requests.ts`. For the tests that go with it, see [Requests that finish late](testing.md#requests-that-finish-late).

### Events: a transactional outbox

<!-- Drawn from: sql kernel.emit; sql kernel.dispatch_tick; sql kernel.claim_events; sql kernel.mark_failed; sql kernel.mark_delivered; ts supabase/functions/dispatch-events/handler.ts handle; ts supabase/functions/dispatch-events/handler.ts deliver. Compared: a018543c -->

```mermaid
flowchart TD
  tx["A write and kernel.emit,<br/>in one transaction"] --> table["kernel.domain_events"]
  cron["pg_cron, each minute"] --> tick["kernel.dispatch_tick"]
  tick -->|"pg_net, with the secret from Vault"| fn["Edge Function<br/>dispatch-events"]
  fn --> claim["kernel.claim_events<br/>for update skip locked"]
  table --> claim
  claim --> route["Call each route"]
  route -->|worked| done["delivered_at is set"]
  route -->|failed| retry["Try again later,<br/>waiting twice as long,<br/>up to an hour"]
  retry -->|"8 attempts"| parked["parked_at is set,<br/>for a person"]
```

**Patterns**

- **Transactional outbox.** The event is a row in the same transaction, so a saved change can't lose its event.
- **Lease.** A claimed row is locked for a time. Two runs never take the same row, and a run that dies gives its rows back when the lease ends.
- **At least once.** A route can run twice for one event, so each route must be idempotent.
- **Circuit breaker.** When a route's service is down, the run stops calling that route, and the events wait for their retry.

**Start in** `supabase/migrations/0003_kernel_outbox.sql` and `supabase/functions/dispatch-events/handler.ts`.

### Edge Functions: ports and adapters

<!-- Drawn from: ts supabase/functions/_shared/serve.ts handled; ts supabase/functions/_shared/serve.ts serve. Compared: ca0b2b6d -->

```mermaid
flowchart TD
  request["HTTP request"] --> serve["serve(spec, makeDeps)<br/>_shared/serve.ts"]
  serve --> caller["checkCaller: cron, service,<br/>member, or visitor"]
  caller --> parse["spec.parse(body)"]
  parse --> handle["spec.handle(input, adapter)<br/>handler.ts, no outside calls"]
  handle --> adapter["adapter.ts"]
  adapter --> db["api functions"]
  adapter --> outside["Outside service"]
  handle -->|Result| status["HTTP status and JSON"]
```

**Patterns**

- **Ports and adapters.** `handler.ts` decides what to do and knows only an interface. `adapter.ts` makes the real calls. Tests give the handler a stand-in.
- **One entry.** Every function goes through `serve`, which checks the caller before it reads the body.
- **No rules.** The function calls `api`, and the database decides.

**Start in** `supabase/functions/_shared/serve.ts` and [Edge Functions](agents/functions.md).

### Registries: a lower module calls a higher one

<!-- Drawn from: sql moderation.report; sql content.post_snapshot. Compared: ca873f83 -->

```mermaid
flowchart TD
  content["content, a higher module"] -->|"its migration adds a row"| types["moderation.subject_types<br/>type, snapshot_fn, set_hidden_fn,<br/>scope_fn, owner_fn"]
  report["moderation, a lower module"] -->|"looks up the type post"| types
  types -->|"names content.post_snapshot"| run["execute format(...)"]
  report --> run
  run --> answer["A copy of the post,<br/>kept as evidence"]
```

**Pattern: registry of functions.** The columns have the type `regprocedure`, so Postgres refuses the name of a function that doesn't exist. Account erasure works the same way, with `kernel.purge_steps`. `media.referrers` is a registry too, but of the columns that hold photos.

**Start in** `supabase/migrations/0014_moderation.sql` and [ADR 0005](adr/0005-registries.md).

## Signing up: a state machine

For the states, see [The gate](architecture.md#the-gate).

<!-- Drawn from: sql identity.advance; sql identity.guard_access_state; sql identity.on_auth_user_created; sql api.get_gate; ts packages/identity/src/gate.ts nextGateStep; ts apps/mobile/src/gate/appGate.ts useGateDecision. Compared: 60b3720f -->

```mermaid
flowchart TD
  auth["Supabase Auth<br/>adds a user"] -->|trigger| account["identity.accounts<br/>a trigger refuses any<br/>other change of state"]
  step["A gate screen"] --> rpc["api.submit_age_check,<br/>redeem_invite, accept_rules"]
  rpc --> advance["identity.advance(account, step)"]
  advance -->|"select ... for update"| account
  account --> getgate["api.get_gate"]
  getgate --> controller["createGateController"]
  controller --> hook["useGateDecision"]
  hook --> layout["The two route layouts<br/>redirect to the right screen"]
```

**Patterns**

- **State machine in one function.** Only `identity.advance` changes the state. It locks the account's row, so two steps at once can't both count. The trigger `guard_access_state` refuses a change from anywhere else.
- **Observable store.** The controller holds the state outside React. The layouts read it through `useSyncExternalStore`.
- **Pure decision.** `nextGateStep` maps the state to a screen and has no side effects.

**Start in** `supabase/migrations/0004_identity.sql`, `packages/identity/src/gate.ts`, and `apps/mobile/src/gate/controller.ts`.

## Who can see what: one predicate

For the questions it asks, see [How a read works](architecture.md#how-a-read-works).

<!-- Drawn from: sql content.visible_to; sql api.get_timeline; sql feed.get_timeline. Compared: ce8dd686 -->

```mermaid
flowchart TD
  hook["A hook in a package"] -->|"client.rpc"| fn["api.get_timeline, then<br/>feed.get_timeline:<br/>pages, joins"]
  hook -->|"client.view"| view["A view in api<br/>security_invoker"]
  fn --> visible["View content.posts_visible"]
  visible --> predicate["content.visible_to"]
  policy["RLS policy on<br/>content.posts"] --> predicate
  view --> rls["RLS policy of<br/>each table"]
  predicate --> helpers["Is the author active?<br/>identity.can_participate,<br/>graph.hidden_between,<br/>moderation.is_hidden,<br/>groups.can_view,<br/>groups.sees_past_block"]
```

**Patterns**

- **One predicate.** The policy and the view call the same function, so they can't disagree. It's `stable` SQL, and each module answers its own part of the question.
- **View with the caller's rights.** A view in `api` over a module's tables is `security_invoker`, so RLS filters it for the person who asks.
- **Keyset paging.** A list asks for what comes after the last row it has, by its sort value and ID: time for a timeline, name for the directory. New rows don't shift the pages.

**Start in** `supabase/migrations/0100_staff_visibility.sql` and [ADR 0002](adr/0002-content-visible-to.md).

## Photos: a pipeline with a cleanup

For a photo's path, see [Photos](architecture.md#photos).

<!-- Drawn from: ts packages/media/src/native.ts preparePhoto; ts packages/media/src/index.ts uploadPhoto; ts packages/media/src/index.ts mediaUrl; ts packages/media/src/index.ts signedPhotoUrls; sql media.register_media; sql media.orphans; sql media.referrer_columns. Compared: 36c24335 -->

```mermaid
flowchart TD
  picker["expo-image-picker"] --> resize["expo-image-manipulator<br/>one or two sizes, JPEG"]
  resize --> strip["stripJpegMetadata"]
  strip --> put["storage.upload<br/>a policy checks the folder<br/>and the file's name"]
  put --> register["rpc register_media<br/>looks in storage.objects"]
  register --> media["media.media"]
  media --> url["Public photos: a fixed address<br/>Post photos: a signed link"]
  cron["pg_cron, daily"] --> cleanup["Edge Function<br/>media-cleanup"]
  cleanup --> orphans["media.orphans reads the<br/>columns in media.referrers"]
  orphans --> media
```

**Patterns**

- **Upload, then register.** The file goes to Storage first. The database lists it only if the files are there.
- **The path is the permission to upload.** The first folder is the account's ID, so a policy can compare it with `auth.uid()`.
- **The post is the permission to look.** Before Storage signs a link to a post's photo, a policy asks whether the member uploaded it, can see a post that has it, or can open a moderation case that names it.
- **Reference by ID.** Other modules keep only the photo's ID, and ask `@kv/media` for its address.
- **Garbage collection.** A photo that no registered column names is deleted after a day. A new column that holds photo IDs needs a row in `media.referrers`, or its photos are deleted.

**Start in** `packages/media/src/index.ts`, `packages/media/src/native.ts`, and `supabase/functions/media-cleanup/handler.ts`.

## Live messages: a signal, then a read

For who gets the signal, see [Live messages](architecture.md#live-messages).

<!-- Drawn from: sql messaging.broadcast_message; sql messaging.channel_events; sql messaging.may_join; ts packages/messaging/src/index.ts subscribe; ts packages/messaging/src/index.ts conversationStore; ts packages/messaging/src/index.ts watchConversation. Compared: 6fb8a850 -->

```mermaid
flowchart TD
  insert["A new message, or a held<br/>one that's let through"] -->|trigger| cast["messaging.broadcast_message"]
  cast --> send["realtime.send, private,<br/>once for each recipient"]
  send --> socket["Realtime channel<br/>inbox:(account ID)"]
  policy["Policy on realtime.messages<br/>calls messaging.may_join"] -.-> socket
  socket --> hub["One hub for each client<br/>subscribe()"]
  hub --> list["conversationStore"]
  hub --> chat["watchConversation"]
  list & chat -->|"client.rpc"| read["api.list_conversations,<br/>api.list_messages"]
  list --> hooks["useConversations,<br/>useUnreadTotal"]
```

**Patterns**

- **Signal, not data.** The broadcast holds IDs and a time, so the text always passes the read rules at the moment it's read.
- **One socket, many listeners.** Realtime allows one channel for each topic, so the hub joins once and shares it. It leaves after the last listener stops.
- **Catch up on join.** Each time the channel joins, the listeners read what's new, which makes up for the signals they missed while they were away.
- **Folded refreshes.** Signals that arrive during a read cause one more read, not one each.

**Start in** `supabase/migrations/0037_messaging_realtime.sql` and `packages/messaging/src/index.ts`.

## From a pull request to dev: gates and guarded jobs

For the steps, see [From a pull request to dev](deployment.md#from-a-pull-request-to-dev).

<!-- Drawn from: jobs .github/workflows/ci.yml; jobs .github/workflows/pr-gates.yml; jobs .github/workflows/owner-review.yml; jobs .github/workflows/hosted.yml. Compared: 6b82bfcc -->

```mermaid
flowchart TD
  pr["Pull request"] -->|"event pull_request"| ci["ci.yml<br/>runs the branch's code,<br/>with no secrets"]
  pr -->|"event pull_request_target"| gates["pr-gates.yml and<br/>owner-review.yml<br/>Was this exact change reviewed?<br/>Must the owner approve it?"]
  ci & gates --> main["main"]
  main -->|"workflow_dispatch"| guard["hosted.yml, job guard"]
  guard --> hosted["hosted.yml, job run<br/>secrets of one environment"]
  hosted --> migrate["migrate.mjs, with pg:<br/>one transaction for<br/>each migration"]
  hosted --> deploy["supabase functions<br/>deploy"]
```

**Patterns**

- **The gate isn't in the change.** `pr-gates.yml` and `owner-review.yml` start on `pull_request_target`, which runs the copy on `main`, so a pull request can't change these two for itself. `ci.yml` runs the branch's own copy, so a change to a workflow file is one of the changes that wait for the owner.
- **Approval is an environment.** When the owner must approve, a job in `owner-review.yml` waits on a GitHub environment that has the owner as its reviewer.
- **Content hash.** The review names the change by a hash of its content. A push that changes the content changes the hash, and the check turns red.
- **Forward-only migrations.** `scripts/db/migrate.mjs` keeps the text of each migration it applied, and stops if a file changed later.
- **Guard job.** Before any secret is in reach, `guard` checks that the environment still allows only `main`.
- **Secrets stay with the job.** The hosted project's secrets are in a GitHub environment that only `main` can use, and each job gets only the ones it needs.

**Start in** `.github/workflows/`, `.agents/scripts/`, and `tools/hosted/run.mjs`.

## What's next

- See the parts and how they fit together in [Architecture](architecture.md).
- See every package, function, and timed job on the [Map of the app](architecture/map.md).
- Make a change with [Contributing](contributing.md).

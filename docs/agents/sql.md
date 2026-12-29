# SQL conventions

- Migrations: `supabase/migrations/NNNN_name.sql`, never edited once on `main`. Test with `npm run db:test`.
- Each module owns a private schema. `api` is the only exposed schema: `security_invoker` views for reads, thin RPC wrappers for writes.
- Every table has RLS on. `kernel` tables are service role only.
- Function EXECUTE: a function the migration role (postgres) creates gives PUBLIC no EXECUTE (0085 changed the global default), in every schema. Grant each role that must call it by name, as the template below does. Don't write `alter default privileges in schema x revoke execute on functions from public`: a per-schema default only adds to the global one, so it never took PUBLIC's EXECUTE away (the old module migrations' lines did nothing). A test helper called under a switched role needs a grant too (`grant execute on all functions in schema pg_temp to public`). In module schemas `authenticated` executes only the functions listed in `122_module_function_execute.test.sql`: those an RLS policy, a `security_invoker` view or an invoker function on that path calls, plus older predicates kept as they were. Functions called only from `security definer` functions need no grant; they run as the owner. Grant EXECUTE also for a function used in a column default, CHECK constraint, generated column or domain check on a table a role writes, and for a function inside a view that isn't `security_invoker`; trigger functions need no grant. An `api` RPC or view an edge function uses needs `grant ... to service_role` as well, since the template grants only `authenticated`.
- Thresholds: `kernel.config('module.key')`. A trigger keeps each value's JSON type; end the key of a time zone in `time_zone`, so that it takes only a real one. Events: `kernel.emit('module.event', '{"id": ...}')` in the same transaction; ids only, no text.
- `supabase/tests/000_invariants.test.sql` fails on: a module table without RLS; a security definer function without a pinned `search_path` or executable by `anon`/`public`; a module-schema function (definer or not) executable by `anon` or `public` (`module_execute`); an `api` view that isn't `security_invoker`; a write RPC (name starts `create_`, `add_`, `send_`, `update_`, `edit_`, `set_`, or listed in `kernel.write_rpcs`) that doesn't call `kernel.emit` and, once it exists, `moderation.admit`; an `api` function members can call that may change state (volatile) and is neither a write RPC nor listed under rule `write_listed`; an `api` view over `content.posts` that skips `posts_visible`. A thin `api` wrapper passes when it calls the module function of the same name. Reviewed exceptions go in `supabase/invariant_exemptions.sql` (owner review).
- Search: index `kernel.normalize(col)` with `extensions.gin_trgm_ops`; full text uses `kernel.search`.
- Health: every cron job and outside sync writes `kernel.job_runs`, gets an `ops.expectations` row and is on the map (`npm run map`); every queue gets a backlog row (kind `queue`); all in the same migration (kind, thresholds, level, owner, runbook page). Health-check thresholds live in `ops.expectations`, not `kernel.config`. pgTAP 100 and `tools/__tests__/runbook.test.js` fail on a `kv-` cron job without one.
- Sends that repeat: an api call that adds something each time it runs takes a last argument `key uuid default null`, made on the device. The wrapper asks `kernel.first_result(me, '<call>', key, <the arguments as jsonb>)` before the module function: null means do the work and pass its result to `kernel.keep_result`; anything else is the first result, which it returns. A repeat then writes nothing and counts against no limit, and the same key with other arguments is refused with `kv:repeat_differs`. See `api.create_post` in `0150_repeat_sends_once.sql`. When you add an argument to an api function, drop the old signature: PostgREST can't choose between two that match.

Write RPC template:

```sql
create function api.create_thing(title text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  new_id uuid;
begin
  -- moderation.admit(...) first (from K38), then the change, then kernel.emit(...)
  insert into things.things (owner, title) values (caller, create_thing.title) returning id into new_id;
  perform kernel.emit('thing.created', jsonb_build_object('id', new_id));
  return new_id;
end $$;
revoke all on function api.create_thing(text) from public, anon;
grant execute on function api.create_thing(text) to authenticated;
```

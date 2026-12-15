# SQL conventions

- Migrations: `supabase/migrations/NNNN_name.sql`, never edited once on `main`. Test with `npm run db:test`.
- Each module owns a private schema. `api` is the only exposed schema: `security_invoker` views for reads, thin RPC wrappers for writes.
- Every table has RLS on. `kernel` tables are service role only.
- Thresholds: `kernel.config('module.key')`. Events: `kernel.emit('module.event', '{"id": ...}')` in the same transaction; ids only, no text.
- Search: index `kernel.normalize(col)` with `extensions.gin_trgm_ops`; full text uses `kernel.search`.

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

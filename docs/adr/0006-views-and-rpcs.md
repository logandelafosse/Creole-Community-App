# 0006: Views for reads, RPCs for writes

Status: accepted

Module tables live in private schemas. The `api` schema is the only exposed schema: `security_invoker` views for reads and thin RPC wrappers for writes. Write functions are `security definer` with `set search_path = ''` and read the caller from `auth.uid()`.

Why: RLS and one write path make the database the place where rules live.

Consequence: generated types cover `api` only, so a table write from the client is a type error, and lint backs it up.

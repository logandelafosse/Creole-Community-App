-- 0001 kernel: the plumbing every module uses.
-- Exposed schema: api (views for reads, RPC wrappers for writes).
-- Private schema: kernel (outbox, config, search helpers).

-- Extensions ---------------------------------------------------------------
create extension if not exists unaccent with schema extensions;
create extension if not exists pg_trgm with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- Schemas ------------------------------------------------------------------
create schema if not exists api;
grant usage on schema api to anon, authenticated, service_role;

create schema if not exists kernel;
revoke all on schema kernel from public, anon, authenticated;
grant usage on schema kernel to service_role;

-- Functions in private schemas are not callable by default; write RPCs
-- (security definer) call them as their owner.
alter default privileges in schema kernel revoke execute on functions from public;
alter default privileges in schema kernel revoke execute on functions from anon, authenticated;

-- Outbox -------------------------------------------------------------------
create table kernel.domain_events (
  id bigint generated always as identity primary key,
  event_type text not null check (event_type ~ '^[a-z_]+\.[a-z_]+$'),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  attempts integer not null default 0 check (attempts >= 0),
  last_error text
);
create index domain_events_undelivered on kernel.domain_events (id) where delivered_at is null;
alter table kernel.domain_events enable row level security;

-- Records an event in the caller's transaction; a rollback removes it.
-- Payloads carry ids and a recipients hint, never text content.
create function kernel.emit(event_type text, payload jsonb default '{}'::jsonb)
returns bigint
language sql
set search_path = ''
as $$
  insert into kernel.domain_events (event_type, payload)
  values (emit.event_type, coalesce(emit.payload, '{}'::jsonb))
  returning id
$$;

-- Config -------------------------------------------------------------------
create table kernel.config (
  key text primary key check (key ~ '^[a-z_]+\.[a-z0-9_]+$'),
  value jsonb not null,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table kernel.config enable row level security;

-- Value for a namespaced key such as 'feed.source_daily_cap', or null.
create function kernel.config(key text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select c.value from kernel.config c where c.key = config.key
$$;

-- Search helpers -----------------------------------------------------------
-- Lowercase, strip accents, collapse spaces: 'Kréyòl' -> 'kreyol'.
-- Immutable so it can back an index:
--   create index ... using gin (kernel.normalize(name) extensions.gin_trgm_ops);
create function kernel.normalize(input text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select nullif(
    btrim(regexp_replace(
      lower(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(input, ''))),
      '\s+', ' ', 'g'
    )),
    ''
  )
$$;

-- Full-text configuration: simple dictionary over unaccented words.
create text search configuration kernel.search (copy = pg_catalog.simple);
alter text search configuration kernel.search
  alter mapping for hword, hword_part, word with extensions.unaccent, pg_catalog.simple;

-- Grants -------------------------------------------------------------------
revoke all on all tables in schema kernel from public, anon, authenticated;
revoke all on all sequences in schema kernel from public, anon, authenticated;
revoke execute on all functions in schema kernel from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema kernel to service_role;
grant usage on all sequences in schema kernel to service_role;
grant execute on all functions in schema kernel to service_role;

-- 0002 kernel invariants: reviewed exceptions to the structural rules
-- checked by supabase/tests/000_invariants.test.sql.
-- Rows live in supabase/invariant_exemptions.sql (owner-reviewed).

create table kernel.invariant_exemptions (
  object text not null,
  rule text not null check (
    rule in ('rls', 'definer_search_path', 'definer_execute', 'security_invoker',
             'admit', 'emit', 'posts_visible')
  ),
  reason text not null check (length(btrim(reason)) >= 10),
  created_at timestamptz not null default now(),
  primary key (object, rule)
);
alter table kernel.invariant_exemptions enable row level security;

-- Extra write RPCs whose names don't start with a write verb.
create table kernel.write_rpcs (
  object text primary key,
  created_at timestamptz not null default now()
);
alter table kernel.write_rpcs enable row level security;

revoke all on kernel.invariant_exemptions, kernel.write_rpcs from public, anon, authenticated;
grant select, insert, update, delete on kernel.invariant_exemptions, kernel.write_rpcs to service_role;

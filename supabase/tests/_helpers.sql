-- Helpers for pgTAP files. Loaded once before the tests run.
-- Every test file runs inside begin ... rollback, so helpers that write
-- (make_account) leave nothing behind.
create schema if not exists tests;
grant usage on schema tests to anon, authenticated, service_role;

-- Tests call pgTAP under switched roles. On a plain Postgres server pgTAP
-- belongs to the migration role, whose new functions give PUBLIC no EXECUTE
-- since 0085, so open them here. (On Supabase, supabase_admin owns pgTAP and
-- PUBLIC already has EXECUTE.)
do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure
    from pg_depend d
    join pg_extension e on e.oid = d.refobjid
    join pg_proc p on p.oid = d.objid
    where e.extname = 'pgtap' and d.classid = 'pg_proc'::regclass and d.deptype = 'e'
      and p.proowner = current_user::regrole
  loop
    execute format('grant execute on function %s to public', f);
  end loop;
end $$;

-- Act as a signed-in member: role authenticated with the given account id.
-- Sets both the claims object and the older per-claim settings, because
-- auth.uid() reads one or the other depending on the auth version.
create or replace function tests.set_member(account_id uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', account_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', account_id::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  execute 'set local role authenticated';
end $$;

-- Act as a visitor who is not signed in.
create or replace function tests.set_anon() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  execute 'set local role anon';
end $$;

-- Act as the server (Edge Functions with the service key).
create or replace function tests.set_service() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  execute 'set local role service_role';
end $$;

-- Go back to the role that runs migrations.
create or replace function tests.reset_role() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  execute 'reset role';
end $$;

-- Make a sign-in account and return its id. Call before switching role.
create or replace function tests.make_account(email text default null) returns uuid
language plpgsql as $$
declare
  new_id uuid := gen_random_uuid();
begin
  insert into auth.users (id, email)
  values (new_id, coalesce(email, 'test-' || new_id || '@example.test'));
  return new_id;
end $$;

-- Run one statement as this member and return its value, or the error's message.
create or replace function tests.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

grant execute on all functions in schema tests to anon, authenticated, service_role;

-- Structural invariants ----------------------------------------------------
-- Module schemas: every schema except platform, extension and test ones.
create or replace function tests.module_schemas() returns setof name
language sql stable as $$
  select n.nspname
  from pg_namespace n
  where n.nspname not like 'pg\_%'
    and n.nspname not like '\_%'
    and n.nspname not in (
      'information_schema', 'public', 'api', 'tests', 'extensions', 'auth', 'storage',
      'realtime', 'graphql', 'graphql_public', 'vault', 'net', 'cron', 'pgsodium',
      'pgsodium_masks', 'supabase_functions', 'supabase_migrations', 'pgbouncer', 'pgtle',
      'topology', 'tiger', 'tiger_data'
    )
    and not exists (
      select from pg_depend d
      where d.classid = 'pg_namespace'::regclass and d.objid = n.oid and d.deptype = 'e'
    )
$$;

-- Functions written by migrations (not by extensions) in module schemas and api.
create or replace function tests.own_functions()
returns table (oid oid, object text, schema name, name name, definer boolean, def text)
language sql stable as $$
  select p.oid, p.oid::regprocedure::text, n.nspname, p.proname, p.prosecdef,
         case when p.prokind in ('f', 'p') then pg_get_functiondef(p.oid) else '' end
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where (n.nspname in (select tests.module_schemas()) or n.nspname = 'api')
    and p.prokind in ('f', 'p')
    and not exists (
      select from pg_depend d
      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
    )
$$;

-- Every rule broken, minus reviewed exemptions. Empty means all good.
create or replace function tests.invariant_violations()
returns table (rule text, object text)
language sql stable as $$
  with fns as (select * from tests.own_functions()),
  writes as (
    select f.* from fns f
    where f.name ~ '^(create|add|send|update|edit|set)_'
       or f.oid in (select to_regprocedure(w.object) from kernel.write_rpcs w)
  ),
  -- A thin api wrapper passes when it calls a module function of the same name.
  wrapper_ok as (
    select a.object, m.def
    from writes a
    join writes m on m.name = a.name and m.schema <> 'api'
    where a.schema = 'api' and a.def ~ (m.schema || '\.' || m.name || '\s*\(')
  ),
  found as (
    select 'rls'::text, format('%I.%I', n.nspname, c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in (select tests.module_schemas())
      and c.relkind in ('r', 'p') and not c.relrowsecurity
    union all
    select 'definer_search_path', f.object from fns f
    where f.definer and not exists (
      select from pg_proc p, unnest(coalesce(p.proconfig, '{}')) cfg
      where p.oid = f.oid and cfg like 'search_path=%'
    )
    union all
    select 'definer_execute', f.object from fns f
    where f.definer and (
      has_function_privilege('anon', f.oid, 'execute')
      or exists (
        select from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where p.oid = f.oid and a.grantee = 0 and a.privilege_type = 'EXECUTE'
      )
    )
    union all
    -- 0085: a module function (definer or not) runs for anon only through api,
    -- and never through PUBLIC. A per-schema default can't take PUBLIC's
    -- EXECUTE away; revoke by name (docs/agents/sql.md).
    select 'module_execute', f.object from fns f
    where f.schema <> 'api' and (
      has_function_privilege('anon', f.oid, 'execute')
      or exists (
        select from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where p.oid = f.oid and a.grantee = 0 and a.privilege_type = 'EXECUTE'
      )
    )
    union all
    select 'security_invoker', format('%I.%I', n.nspname, c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'api' and c.relkind = 'v'
      and not coalesce(c.reloptions @> '{security_invoker=true}'
                       or c.reloptions @> '{security_invoker=on}', false)
    union all
    select 'admit', w.object from writes w
    where to_regprocedure('moderation.admit(text,text)') is not null
      and coalesce((select x.def from wrapper_ok x where x.object = w.object), w.def)
          !~ 'moderation\.admit\s*\('
    union all
    select 'emit', w.object from writes w
    where coalesce((select x.def from wrapper_ok x where x.object = w.object), w.def)
          !~ 'kernel\.emit\s*\('
    union all
    -- An api function members can call that may change state (volatile) is a
    -- write RPC above, or listed here with the reason it is not one.
    select 'write_listed', f.object from fns f
    join pg_proc p on p.oid = f.oid
    where f.schema = 'api' and p.provolatile = 'v'
      and has_function_privilege('authenticated', f.oid, 'execute')
      and f.oid not in (select w.oid from writes w)
    union all
    select 'posts_visible', format('%I.%I', n.nspname, c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'api' and c.relkind = 'v'
      and to_regclass('content.posts') is not null
      and pg_get_viewdef(c.oid) ~ 'content\.posts\M'
      and pg_get_viewdef(c.oid) !~ 'posts_visible'
  )
  select f.* from found f (rule, object)
  where not exists (
    select from kernel.invariant_exemptions e
    where e.rule = f.rule
      and (e.object = f.object
           or coalesce(to_regprocedure(e.object)::text, to_regclass(e.object)::text) = f.object)
  )
$$;

-- Make an account and walk it through the gate to `active`, accepting the
-- current rules version if one exists. Call before switching role.
create or replace function tests.make_member(email text default null) returns uuid
language plpgsql as $$
declare
  new_id uuid := tests.make_account(email);
  current_version integer := identity.current_rules_version();
begin
  perform identity.advance(new_id, 'age_adult');
  if (select access_state from identity.accounts where account_id = new_id) = 'pending_invite' then
    perform identity.advance(new_id, 'invite_redeemed');
  elsif (select access_state from identity.accounts where account_id = new_id) = 'pending_approval' then
    perform identity.advance(new_id, 'approved');
  end if;
  if current_version is not null then
    insert into identity.rules_acceptances (account_id, version) values (new_id, current_version);
  end if;
  perform identity.advance(new_id, 'rules_accepted');
  return new_id;
end $$;

grant execute on function tests.make_member(text) to anon, authenticated, service_role;

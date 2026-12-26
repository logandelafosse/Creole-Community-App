-- General checks for a hosted database after migrations. Prints one row per
-- problem: "<check>|<object>". No rows means the checks pass.
-- Run by: node scripts/db/migrate.mjs verify --env dev|prod
with module_schemas as (
  select n.oid, n.nspname
  from pg_namespace n
  where n.nspname not like 'pg\_%'
    and n.nspname not like '\_%'
    and n.nspname not in (
      'information_schema', 'public', 'api', 'tests', 'extensions', 'auth', 'storage', 'realtime',
      'graphql', 'graphql_public', 'vault', 'net', 'cron', 'pgsodium', 'pgsodium_masks',
      'supabase_functions', 'supabase_migrations', 'pgbouncer', 'pgtle', 'topology', 'tiger',
      'tiger_data'
    )
    and not exists (
      select from pg_depend d
      where d.classid = 'pg_namespace'::regclass and d.objid = n.oid and d.deptype = 'e'
    )
),
fns as (
  select p.oid, p.oid::regprocedure::text as object, p.prosecdef, p.proconfig, p.proacl, p.proowner,
         n.nspname
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where (n.oid in (select oid from module_schemas) or n.nspname = 'api')
    and not exists (
      select from pg_depend d
      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
    )
)
select 'rls_off', format('%I.%I', n.nspname, c.relname)
from pg_class c join module_schemas n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and not c.relrowsecurity
union all
select 'definer_search_path', f.object from fns f
where f.prosecdef and not exists (
  select from unnest(coalesce(f.proconfig, '{}')) cfg where cfg like 'search_path=%'
)
union all
select 'definer_execute', f.object from fns f
where f.prosecdef and (
  has_function_privilege('anon', f.oid, 'execute')
  or exists (
    select from aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE'
  )
)
union all
-- 0085: a module function runs for anon only through api, never through PUBLIC.
select 'module_execute', f.object from fns f
where f.nspname <> 'api' and (
  has_function_privilege('anon', f.oid, 'execute')
  or exists (
    select from aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE'
  )
)
union all
select 'api_view_not_invoker', format('api.%I', c.relname)
from pg_class c
where c.relnamespace = 'api'::regnamespace and c.relkind = 'v'
  and not coalesce(
    c.reloptions @> '{security_invoker=true}' or c.reloptions @> '{security_invoker=on}', false
  )
union all
-- K66: the private-channel join policy and realtime.send, wherever Realtime's
-- table exists. `select messaging.ensure_realtime_policy()` adds the policy.
select 'realtime_join_policy', 'kv_messaging_join on realtime.messages'
where to_regclass('realtime.messages') is not null
  and not exists (
    select from pg_policies
    where schemaname = 'realtime' and tablename = 'messages' and policyname = 'kv_messaging_join'
  )
union all
select 'realtime_send', 'realtime.send(jsonb,text,text,boolean)'
where to_regclass('realtime.messages') is not null
  and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null
union all
-- supabase/seed.sql is for the local stack, invite code included. Reported
-- unless migrate.mjs said this is the local database, so a run by hand checks too.
select 'local_invite_code', 'LOCAL-INVITE from supabase/seed.sql in identity.invite_codes'
where coalesce(current_setting('kv.verify_env', true), '') <> 'local'
  and exists (
    select from identity.invite_codes c where c.code_hash = identity.invite_hash('LOCAL-INVITE')
  );

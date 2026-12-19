-- K102: the security review's checks that pgTAP can reach.
-- * Realtime: a member who is not in a conversation cannot join or read any
--   channel that carries it, and nobody can broadcast on a member's inbox.
-- * Storage: claim proof is read only by its owner and by staff who may take
--   part; nobody writes into another member's folder.
-- * Admin RPCs refuse an admin whose account is not active.
-- * The exposed schema: `api` holds only views and functions, with the
--   expected grants; no module table is writable by members or visitors, and
--   scripts/db/verify.sql finds nothing.
--
-- The bare database image CI uses has empty realtime and storage schemas, so
-- those parts are skipped there and run against the stand-ins in
-- scripts/db/local-shim.sql. The hosted run is an owner step
-- (docs/security/review-2026-12.md).
begin;
select plan(33);

select to_regclass('realtime.messages') is not null as has_rt,
       to_regclass('storage.objects') is not null as has_st \gset

-- As the member, or as a visitor when `account` is null.
create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  if account is null then perform tests.set_anon(); else perform tests.set_member(account); end if;
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- What Realtime does when a client joins `topic` (realtime.authorize): insert
-- a probe row, then read it back as the member with realtime.topic set.
create function pg_temp.can_join(account uuid, topic text, ext text default 'broadcast')
returns text
language plpgsql as $$
declare
  probe uuid := gen_random_uuid();
  result text;
begin
  execute 'insert into realtime.messages (id, topic, extension) values ($1, $2, $3)'
    using probe, topic, ext;
  if account is null then perform tests.set_anon(); else perform tests.set_member(account); end if;
  perform set_config('realtime.topic', topic, true);
  execute 'select exists (select from realtime.messages where id = $1)::text' into result using probe;
  perform tests.reset_role();
  perform set_config('realtime.topic', '', true);
  return result;
exception when others then
  perform tests.reset_role();
  perform set_config('realtime.topic', '', true);
  return sqlerrm;
end $$;

-- A statement run as the member joined to `topic`.
create function pg_temp.joined(account uuid, topic text, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  perform set_config('realtime.topic', topic, true);
  execute sql into result;
  perform tests.reset_role();
  perform set_config('realtime.topic', '', true);
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  perform set_config('realtime.topic', '', true);
  return sqlerrm;
end $$;

-- Runs only where the table it reads exists (the call sits in a skipped branch otherwise).
create function pg_temp.q(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  execute sql into result;
  return coalesce(result, '');
end $$;

select tests.make_member() as a_id, tests.make_member() as b_id, tests.make_member() as x_id,
       tests.make_member() as mod_id, tests.make_member() as gone_id \gset
insert into identity.roles (account_id, role) values (:'mod_id', 'moderator'), (:'gone_id', 'moderator');
select actors.actor_of(:'b_id') as ba_id \gset
select pg_temp.as_account(:'a_id', format('select api.open_direct(%L)::text', :'ba_id')) as id \gset ab_
select pg_temp.as_account(:'a_id', format('select api.send(%L, %L)::text', :'ab_id', 'Hello there'))
  as id \gset m1_

-- Realtime ----------------------------------------------------------------------------------

select is(
  pg_temp.as_account(:'x_id', format('select messaging.may_join(%L)::text', 'inbox:' || :'b_id')),
  'false', 'a member outside the conversation may not join a participant''s inbox');
select is(
  pg_temp.as_account(:'x_id', format('select messaging.may_join(%L)::text', 'conversation:' || :'ab_id')),
  'false', 'nor a channel named after the conversation');
select is(
  pg_temp.as_account(:'a_id', format('select messaging.may_join(%L)::text', 'conversation:' || :'ab_id')),
  'false', 'there is no conversation channel, even for a participant');
select case when :'has_rt' then is(pg_temp.can_join(:'x_id', 'inbox:' || :'b_id'), 'false',
  'joining someone else''s inbox is refused at the realtime.messages policy') else skip('no Realtime tables', 1) end;
select case when :'has_rt' then is(pg_temp.can_join(:'x_id', 'conversation:' || :'ab_id'), 'false',
  'and so is a conversation topic') else skip('no Realtime tables', 1) end;
select case when :'has_rt' then is(pg_temp.can_join(null, 'inbox:' || :'b_id'), 'false',
  'a visitor joins nothing') else skip('no Realtime tables', 1) end;
select case when :'has_rt' then is(pg_temp.can_join(:'b_id', 'inbox:' || :'b_id', 'presence'), 'false',
  'presence is refused on the inbox') else skip('no Realtime tables', 1) end;
select case when :'has_rt' then is(pg_temp.q(format(
  'select count(*)::text from realtime.messages where topic = %L and payload ->> %L = %L',
  'inbox:' || :'b_id', 'message_id', :'m1_id')), '1',
  'the participant''s inbox carries the message event') else skip('no Realtime tables', 1) end;
select case when :'has_rt' then is(pg_temp.joined(:'x_id', 'inbox:' || :'x_id', format(
  'select count(*)::text from realtime.messages where payload ->> %L = %L', 'message_id', :'m1_id')),
  '0', 'a member joined to their own inbox reads none of another conversation''s events')
  else skip('no Realtime tables', 1) end;
select case when :'has_rt' then is(pg_temp.joined(:'x_id', 'inbox:' || :'b_id', format(
  'select count(*)::text from realtime.messages where payload ->> %L = %L', 'message_id', :'m1_id')),
  '0', 'nor by setting the topic to the participant''s inbox')
  else skip('no Realtime tables', 1) end;
select case when :'has_rt' then matches(pg_temp.joined(:'x_id', 'inbox:' || :'b_id', format(
  'insert into realtime.messages (topic, extension, payload) values (%L, %L, %L) returning topic',
  'inbox:' || :'b_id', 'broadcast', '{"message_id": "x"}')),
  'row-level security', 'nobody broadcasts on a member''s inbox')
  else skip('no Realtime tables', 1) end;

-- Storage: claim proof ---------------------------------------------------------------------

select :'a_id' || '/' || gen_random_uuid() || '/full.jpg' as path \gset proof_
select case when :'has_st' then pg_temp.q(format(
  'insert into storage.objects (bucket_id, name) values (%L, %L) returning name', 'claims', :'proof_path'))
  end;
select identity.advance(:'gone_id', 'suspend');

select case when :'has_st' then is(pg_temp.as_account(:'a_id', format(
  'select count(*)::text from storage.objects where bucket_id = %L and name = %L', 'claims', :'proof_path')),
  '1', 'the owner reads their claim proof') else skip('no Storage tables', 1) end;
select case when :'has_st' then is(pg_temp.as_account(:'mod_id', format(
  'select count(*)::text from storage.objects where bucket_id = %L and name = %L', 'claims', :'proof_path')),
  '1', 'a moderator reads it') else skip('no Storage tables', 1) end;
select case when :'has_st' then is(pg_temp.as_account(:'b_id', format(
  'select count(*)::text from storage.objects where bucket_id = %L', 'claims')),
  '0', 'another member reads no claim proof') else skip('no Storage tables', 1) end;
select case when :'has_st' then is(pg_temp.as_account(null, format(
  'select count(*)::text from storage.objects where bucket_id = %L', 'claims')),
  '0', 'nor does a visitor') else skip('no Storage tables', 1) end;
select case when :'has_st' then is(pg_temp.as_account(:'gone_id', format(
  'select count(*)::text from storage.objects where bucket_id = %L', 'claims')),
  '0', 'nor a suspended moderator') else skip('no Storage tables', 1) end;
select case when :'has_st' then matches(pg_temp.as_account(:'b_id', format(
  'insert into storage.objects (bucket_id, name) values (%L, %L) returning name',
  'claims', :'a_id' || '/' || gen_random_uuid() || '/full.jpg')),
  'row-level security', 'nobody uploads into another member''s folder') else skip('no Storage tables', 1) end;
select case when :'has_st' then is(pg_temp.as_account(:'b_id', format(
  'with d as (delete from storage.objects where name = %L returning 1) select count(*)::text from d',
  :'proof_path')), '0', 'or deletes from it') else skip('no Storage tables', 1) end;
select case when :'has_st' then is(pg_temp.q(format(
  'select public::text from storage.buckets where id = %L', 'claims')), 'false',
  'the claims bucket is private') else skip('no Storage tables', 1) end;

-- Admins whose account is not active ------------------------------------------------------

select tests.make_member() as adm_id, tests.make_member() as adm2_id \gset
insert into identity.roles (account_id, role) values (:'adm_id', 'admin'), (:'adm2_id', 'admin');
select identity.advance(:'adm2_id', 'request_deletion');
select is(pg_temp.as_account(:'adm_id', 'select count(*)::text from api.list_pending_accounts()'),
  '0', 'an active admin lists accounts waiting for approval');
select is(pg_temp.as_account(:'adm2_id', 'select count(*)::text from api.list_pending_accounts()'),
  'kv:not_active', 'an admin waiting for deletion does not');
select is(pg_temp.as_account(:'adm2_id', 'select api.get_signup_mode()'),
  'kv:not_active', 'nor reads the sign-up mode');

-- The exposed schema -----------------------------------------------------------------------

select is(
  (select array_agg(distinct c.relkind::text) from pg_class c
   where c.relnamespace = 'api'::regnamespace and c.relkind not in ('i', 'c')),
  array['v'], 'api holds views and no table, sequence or materialized view');
select is(
  (select count(*)::integer from pg_class c
   where c.relnamespace = 'api'::regnamespace and c.relkind = 'v'
     and not coalesce(c.reloptions @> '{security_invoker=true}', false)),
  0, 'every api view runs as the caller');
select is(
  (select count(*)::integer from pg_class c
   where c.relnamespace = 'api'::regnamespace and c.relkind = 'v'
     and (has_table_privilege('anon', c.oid, 'select')
          or has_table_privilege('authenticated', c.oid, 'insert, update, delete, truncate'))),
  0, 'api views are read by members only, never written');
select is(
  (select count(*)::integer from pg_proc p where p.pronamespace = 'api'::regnamespace and p.prokind <> 'f'),
  0, 'api routines are functions');
select is(
  (select array_agg(p.oid::regprocedure::text) from pg_proc p
   where p.pronamespace = 'api'::regnamespace and has_function_privilege('anon', p.oid, 'execute')),
  array['api.list_sign_in_methods()'], 'visitors call only list_sign_in_methods');
select is(
  (select count(*)::integer from pg_proc p
   where p.pronamespace = 'api'::regnamespace
     and exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where a.grantee = 0)),
  0, 'no api function is executable by public');
select is(
  (select count(*)::integer from pg_proc p
   where p.pronamespace = 'api'::regnamespace and p.prosecdef
     and has_function_privilege('authenticated', p.oid, 'execute')
     and p.prosrc not like '%auth.uid()%' and p.prosrc not like '%require_admin%'),
  0, 'every definer function members call reads the caller from the session');
select is(
  (select array_agg(format('%I.%I', n.nspname, c.relname) order by 1) from pg_class c
   join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p', 'v', 'm', 'f')
     and n.nspname in (select tests.module_schemas())
     and has_table_privilege('anon', c.oid, 'select')),
  array['identity.sign_in_methods'], 'visitors read one table: the sign-in methods, through RLS');
select is(
  (select count(*)::integer from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p', 'v', 'm', 'f')
     and n.nspname in (select tests.module_schemas())
     and (has_table_privilege('anon', c.oid, 'insert, update, delete, truncate')
          or has_table_privilege('authenticated', c.oid, 'insert, update, delete, truncate'))),
  0, 'no module table is writable by members or visitors');
select is(
  (select count(*)::integer from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p') and not c.relrowsecurity
     and n.nspname in (select tests.module_schemas())
     and (has_table_privilege('anon', c.oid, 'select, insert, update, delete')
          or has_table_privilege('authenticated', c.oid, 'select, insert, update, delete'))),
  0, 'every module table members or visitors may read has RLS on');

\set verify_sql `cat scripts/db/verify.sql`
select is(
  pg_temp.q(format('select count(*)::text from (%s) v', rtrim(:'verify_sql', E'; \n'))),
  '0', 'scripts/db/verify.sql finds nothing');

select * from finish();
rollback;

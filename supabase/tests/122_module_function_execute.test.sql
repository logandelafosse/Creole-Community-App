-- 0085: functions in module schemas run for anon and authenticated only where
-- a member's own query evaluates them, and new ones start closed.
begin;
select plan(9);

-- Every module-schema function authenticated may execute. Anything else runs
-- only inside security definer functions (as their owner) or for service_role.
-- Add to this list only with the policy, view or invoker function that needs it.
select is(
  array(
    select p.oid::regprocedure::text
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in (select tests.module_schemas())
      and has_function_privilege('authenticated', p.oid, 'execute')
    order by 1),
  array(select x from unnest(array[
    -- Reached by a member's own query: RLS policies, security_invoker views
    -- and the invoker functions on that path (0085 names each one,
    -- 0093 the block check in actor_view, 0100 the two sees_past_block, 0112 the photos in
    -- a case, 0141 who sees a photo's record).
    'actors.actor_of(uuid)',
    'content.comment_visible_to(uuid,content.comments)',
    'content.post_photo_visible(uuid)',
    'content.visible_to(uuid,content.posts)',
    'graph.blocked_between(uuid,uuid)',
    'graph.hidden_between(uuid,uuid)',
    'graph.sees_past_block(uuid,uuid)',
    'groups.avatar_visible(uuid)',
    'groups.can_view(uuid,uuid)',
    'groups.photo_visible(uuid)',
    'groups.sees_past_block(uuid,uuid,uuid)',
    'identity.can_participate(uuid)',
    'identity.has_role(uuid,text)',
    'messaging.avatar_visible(uuid)',
    'messaging.may_join(text)',
    'moderation.is_hidden(text,uuid)',
    'moderation.may_see_case_photo(uuid)',
    -- Granted by earlier migrations and kept: read-only predicates and the
    -- moderation gate, which 040, 050, 051, 054 and 089 call as a member.
    'actors.can_act_as(uuid,uuid)',
    'graph.follows(uuid,uuid)',
    'graph.may_ask_about(uuid)',
    'groups.can_post(uuid,uuid)',
    'groups.is_organizer(uuid,uuid)',
    'groups.may_ask_about(uuid)',
    'groups.member_group_ids(uuid)',
    'identity.active_days(uuid)',
    'identity.participation_problem(uuid)',
    'identity.require_participant(uuid)',
    'moderation.admit(text,text)',
    'moderation.require(moderation.admission)'
  ]::text[]) x order by 1),
  'authenticated executes only the listed module functions'
);

select is(
  array(
    select p.oid::regprocedure::text
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in (select tests.module_schemas())
      and has_function_privilege('anon', p.oid, 'execute')
    order by 1),
  '{}'::text[], 'anon executes no module function'
);

select is(
  array(select object from tests.invariant_violations() where rule = 'module_execute' order by 1),
  '{}'::text[], 'no module function is executable by PUBLIC or anon (invariant)'
);

-- Functions the migration role creates from now on start closed, in a module
-- schema and in api alike: each grant has to be written out.
create function kernel.probe_0085() returns integer language sql as 'select 1';
create function content.probe_0085() returns integer language sql as 'select 1';
create function api.probe_0085() returns integer language sql as 'select 1';

select ok(
  not exists (
    select from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.proname = 'probe_0085' and a.grantee = 0
  ),
  'a new function gives PUBLIC no EXECUTE'
);
select ok(
  not has_function_privilege('anon', 'kernel.probe_0085()', 'execute')
    and not has_function_privilege('authenticated', 'kernel.probe_0085()', 'execute'),
  'a new kernel function is not executable by anon or authenticated'
);
select ok(
  not has_function_privilege('anon', 'content.probe_0085()', 'execute')
    and not has_function_privilege('authenticated', 'content.probe_0085()', 'execute'),
  'a new content function is not executable by anon or authenticated'
);
select ok(
  not has_function_privilege('anon', 'api.probe_0085()', 'execute')
    and not has_function_privilege('authenticated', 'api.probe_0085()', 'execute'),
  'a new api function needs its own grant'
);
select is(
  array(select object from tests.invariant_violations() where rule = 'module_execute' order by 1),
  '{}'::text[], 'the new module functions break no invariant'
);

-- The rule itself: a module function left open to PUBLIC is reported.
grant execute on function content.probe_0085() to public;
select is(
  array(select object from tests.invariant_violations() where rule = 'module_execute' order by 1),
  array['content.probe_0085()']::text[], 'a module function open to PUBLIC breaks the invariant'
);

select * from finish();
rollback;

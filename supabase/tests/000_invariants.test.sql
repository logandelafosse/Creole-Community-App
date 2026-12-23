-- K18: structural rules every module schema must keep.
-- Rules and exemptions: tests.invariant_violations() in _helpers.sql and
-- supabase/invariant_exemptions.sql (owner-reviewed).
begin;
select plan(9);

select is(
  array(select object from tests.invariant_violations() where rule = 'rls' order by 1),
  '{}'::text[], 'RLS is on for every table in module schemas'
);
select is(
  array(select object from tests.invariant_violations() where rule = 'definer_search_path' order by 1),
  '{}'::text[], 'every security definer function pins search_path'
);
select is(
  array(select object from tests.invariant_violations() where rule = 'definer_execute' order by 1),
  '{}'::text[], 'no security definer function is executable by anon or public'
);
select is(
  array(select object from tests.invariant_violations() where rule = 'module_execute' order by 1),
  '{}'::text[], 'no module function is executable by anon or public'
);
select is(
  array(select object from tests.invariant_violations() where rule = 'security_invoker' order by 1),
  '{}'::text[], 'every api view is security_invoker'
);
select case
  when to_regprocedure('moderation.admit(text,text)') is null
    then skip('moderation.admit does not exist yet', 1)
  else is(
    array(select object from tests.invariant_violations() where rule = 'admit' order by 1),
    '{}'::text[], 'every write RPC calls moderation.admit')
end;
select is(
  array(select object from tests.invariant_violations() where rule = 'emit' order by 1),
  '{}'::text[], 'every write RPC calls kernel.emit'
);
select case
  when to_regclass('content.posts') is null
    then skip('content.posts does not exist yet', 1)
  else is(
    array(select object from tests.invariant_violations() where rule = 'posts_visible' order by 1),
    '{}'::text[], 'every api view over posts reads content.posts_visible')
end;

select is(
  array(select object from tests.invariant_violations() where rule = 'write_listed' order by 1),
  '{}'::text[], 'every api function members can call that changes state is a write RPC or listed'
);

select * from finish();
rollback;

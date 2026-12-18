-- K59: onboarding suggestions. Only an admin sets the list, which keeps the
-- admin's order; every member reads it with their own state (following a
-- page; their role or a pending request in a group); hidden, deleted and
-- inactive targets are left out; finishing the gate step is recorded once.
begin;
select plan(57);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- The list as kind:name:state, in order, or the error.
create function pg_temp.list(account uuid) returns text
language sql as $$
  select pg_temp.as_account(account, $q$
    select coalesce(string_agg(
      kind || ':' || name || ':' ||
        case when kind = 'actor' then case when following then 'following' else 'no' end
             else coalesce(my_role, case when requested then 'requested' else 'none' end) end,
      ',' order by sort), '')
    from api.get_suggestions()$q$)
$$;

create function pg_temp.set(account uuid, refs jsonb) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.set_suggestions(%L)::text', refs))
$$;

create function pg_temp.ref(kind text, id uuid) returns jsonb
language sql as $$
  select jsonb_build_object('kind', kind, 'id', id)
$$;

-- Run a text query in a read-only subtransaction, as PostgREST runs a stable
-- function, then roll the subtransaction back so the test goes on read-write.
create function pg_temp.read_only(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform set_config('transaction_read_only', 'on', true);
  execute sql into result;
  raise exception using errcode = 'KV000', message = coalesce(result, '');
exception when sqlstate 'KV000' then
  return sqlerrm;
end $$;

create function pg_temp.last_event(kind text) returns jsonb
language sql as $$
  select payload from kernel.domain_events where event_type = kind order by id desc limit 1
$$;

-- People: an admin, two members, an account still in the gate, and a
-- suspended admin and a suspended member.
select tests.make_member() as id \gset admin_
select tests.make_member() as id \gset sadm_
insert into identity.roles (account_id, role) values (:'admin_id', 'admin'), (:'sadm_id', 'admin');
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset n_
select tests.make_member() as id \gset s_
select tests.make_account() as id \gset gate_
insert into moderation.sanctions (account_id, kind, until)
values (:'sadm_id', 'suspension', now() + interval '3 days'),
       (:'s_id', 'suspension', now() + interval '3 days');

-- Pages: one to suggest, one a moderator will hide, one that will go
-- inactive, and one that blocks m.
insert into actors.actors (kind) values ('page') returning actor_id as id \gset alpha_
insert into actors.actors (kind) values ('page') returning actor_id as id \gset hid_
insert into actors.actors (kind) values ('page') returning actor_id as id \gset quiet_
insert into actors.actors (kind) values ('page') returning actor_id as id \gset wall_
insert into actors.pages (actor_id, name) values
  (:'alpha_id', 'Alpha Page'), (:'hid_id', 'Hidden Page'), (:'quiet_id', 'Quiet Page'),
  (:'wall_id', 'Wall Page');

-- Groups: open, approval, one to delete, one already deleted.
insert into groups.groups (name, visibility, join_policy)
values ('Open Room', 'public', 'open') returning group_id as id \gset open_
insert into groups.groups (name, visibility, join_policy)
values ('Ask Room', 'private', 'approval') returning group_id as id \gset ask_
insert into groups.groups (name, visibility, join_policy)
values ('Doomed Room', 'public', 'open') returning group_id as id \gset doomed_
insert into groups.groups (name, visibility, join_policy, state)
values ('Gone Room', 'public', 'open', 'deleted') returning group_id as id \gset gone_

-- Setting the list ------------------------------------------------------------------
select is(pg_temp.set(:'admin_id', jsonb_build_array(
    pg_temp.ref('group', :'ask_id'), pg_temp.ref('actor', :'alpha_id'),
    pg_temp.ref('group', :'open_id'))),
  '3', 'an admin sets the list and gets the count back');
select is(pg_temp.list(:'m_id'),
  'group:Ask Room:none,actor:Alpha Page:no,group:Open Room:none',
  'a member reads it in the admin''s order, with nothing followed or joined yet');
select is(pg_temp.read_only(format('select pg_temp.list(%L)', :'m_id')),
  'group:Ask Room:none,actor:Alpha Page:no,group:Open Room:none',
  'the list reads in a read-only transaction');
select is(pg_temp.last_event('suggestions.set'),
  jsonb_build_object('changed_by', :'admin_id'::uuid, 'count', 3),
  'setting emits suggestions.set with ids and the count only');

-- My state after one tap each --------------------------------------------------------
select pg_temp.as_account(:'m_id', format('select api.follow(%L)', :'alpha_id'));
select pg_temp.as_account(:'m_id', format('select api.join(%L)', :'open_id'));
select pg_temp.as_account(:'m_id', format('select api.join(%L)', :'ask_id'));
select is(pg_temp.list(:'m_id'),
  'group:Ask Room:requested,actor:Alpha Page:following,group:Open Room:member',
  'each suggestion shows my new state: requested, following, member');
select is(pg_temp.list(:'n_id'),
  'group:Ask Room:none,actor:Alpha Page:no,group:Open Room:none',
  'another member sees only their own state');
insert into groups.memberships (group_id, actor_id, role)
values (:'ask_id', actors.actor_of(:'n_id'), 'owner');
select is(pg_temp.list(:'n_id'),
  'group:Ask Room:owner,actor:Alpha Page:no,group:Open Room:none', 'and their role');

-- Replacing the list ------------------------------------------------------------------
select is(pg_temp.set(:'admin_id', jsonb_build_array(
    pg_temp.ref('actor', :'alpha_id'), pg_temp.ref('group', :'open_id'))),
  '2', 'setting again replaces the list');
select is(pg_temp.list(:'n_id'), 'actor:Alpha Page:no,group:Open Room:none',
  'in the new order, without the dropped group');
select is(pg_temp.set(:'admin_id', '[]'), '0', 'an empty list clears it');
select is(pg_temp.list(:'n_id'), '', 'and members then read no suggestions');

-- Who may set it ------------------------------------------------------------------------
select is(pg_temp.set(:'admin_id', jsonb_build_array(
    pg_temp.ref('actor', :'alpha_id'), pg_temp.ref('group', :'open_id'))),
  '2', 'the admin sets a list again');
select is(pg_temp.set(:'m_id', jsonb_build_array(pg_temp.ref('actor', :'alpha_id'))),
  'kv:forbidden', 'a member who is not an admin may not set the list');
select is(pg_temp.set(:'gate_id', '[]'), 'kv:not_active',
  'an account still in the gate may not either');
select is(pg_temp.set(:'sadm_id', '[]'), 'kv:suspended',
  'nor may a suspended admin');
select is(pg_temp.list(:'n_id'), 'actor:Alpha Page:no,group:Open Room:none',
  'a refused call leaves the existing list as it was');

-- What a list may hold -------------------------------------------------------------------
select is(pg_temp.set(:'admin_id', '{"kind": "actor"}'), 'kv:invalid', 'not an array');
select is(pg_temp.set(:'admin_id', null), 'kv:invalid', 'no list at all');
select is(pg_temp.set(:'admin_id', '[1]'), 'kv:invalid', 'an element that is a number');
select is(pg_temp.set(:'admin_id', '["x"]'), 'kv:invalid', 'an element that is a string');
select is(pg_temp.set(:'admin_id', jsonb_build_array(pg_temp.ref('post', :'alpha_id'))),
  'kv:invalid', 'an unknown kind');
select is(pg_temp.set(:'admin_id', '[{"kind": "actor", "id": "not-a-uuid"}]'),
  'kv:invalid', 'an id that is not a uuid');
select is(pg_temp.set(:'admin_id', '[{"kind": "group"}]'), 'kv:invalid', 'a missing id');
select is(pg_temp.set(:'admin_id', jsonb_build_array(
    pg_temp.ref('actor', :'alpha_id') || '{"extra": 1}')),
  'kv:invalid', 'an extra key');
select is(pg_temp.set(:'admin_id', jsonb_build_array(
    pg_temp.ref('actor', :'alpha_id'), pg_temp.ref('actor', :'alpha_id'))),
  'kv:invalid', 'the same target twice');
select is(pg_temp.set(:'admin_id', jsonb_build_array(
    pg_temp.ref('actor', actors.actor_of(:'m_id')))),
  'kv:invalid', 'a member actor: only pages are suggested');
select is(pg_temp.set(:'admin_id', jsonb_build_array(
    pg_temp.ref('actor', gen_random_uuid()))), 'kv:not_found', 'a page that does not exist');
select is(pg_temp.set(:'admin_id', jsonb_build_array(pg_temp.ref('group', :'gone_id'))),
  'kv:not_found', 'a deleted group');
select is(pg_temp.set(:'admin_id', jsonb_build_array(pg_temp.ref('group', :'alpha_id'))),
  'kv:not_found', 'a page id given as a group');
update kernel.config set value = '2' where key = 'feed.suggestions_max';
select is(pg_temp.set(:'admin_id', jsonb_build_array(
    pg_temp.ref('actor', :'alpha_id'), pg_temp.ref('group', :'open_id'),
    pg_temp.ref('group', :'ask_id'))),
  'kv:invalid', 'more than feed.suggestions_max targets');
update kernel.config set value = '20' where key = 'feed.suggestions_max';
select is(pg_temp.set(:'admin_id', jsonb_build_array(
    pg_temp.ref('group', :'open_id'), pg_temp.ref('actor', gen_random_uuid()),
    pg_temp.ref('actor', :'alpha_id'))),
  'kv:not_found', 'a missing target in the middle of a list');
select is(pg_temp.list(:'n_id'), 'actor:Alpha Page:no,group:Open Room:none',
  'and none of these refused lists replaced the existing one');

-- What members don't see -------------------------------------------------------------------
select is(pg_temp.set(:'admin_id', jsonb_build_array(
    pg_temp.ref('actor', :'hid_id'), pg_temp.ref('actor', :'quiet_id'),
    pg_temp.ref('group', :'doomed_id'), pg_temp.ref('actor', :'wall_id'),
    pg_temp.ref('actor', :'alpha_id'))),
  '5', 'the admin suggests five targets');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'hid_id');
update actors.actors set status = 'inactive' where actor_id = :'quiet_id';
update groups.groups set state = 'deleted' where group_id = :'doomed_id';
insert into graph.blocks (blocker_actor_id, blocked_actor_id)
values (:'wall_id', actors.actor_of(:'m_id'));
select is(pg_temp.list(:'n_id'), 'actor:Wall Page:no,actor:Alpha Page:no',
  'a hidden page, an inactive page and a deleted group are left out');
select is(pg_temp.list(:'m_id'), 'actor:Alpha Page:following',
  'and so is a page that blocked me');
delete from graph.blocks;
insert into graph.mutes (muter_actor_id, muted_actor_id)
values (actors.actor_of(:'m_id'), :'wall_id');
select is(pg_temp.list(:'m_id'), 'actor:Alpha Page:following', 'or that I muted');

-- Finishing the gate step -------------------------------------------------------------------
select is(pg_temp.as_account(:'n_id', 'select api.suggestions_due()::text'), 'true',
  'a new member has the suggestions step to do');
select is(pg_temp.as_account(:'n_id', 'select api.finish_suggestions()::text'), '',
  'skipping or continuing finishes it');
select is(pg_temp.as_account(:'n_id', 'select api.suggestions_due()::text'), 'false',
  'and then it is done');
select is(pg_temp.read_only(format(
    'select pg_temp.as_account(%L, ''select api.suggestions_due()::text'')', :'n_id')),
  'false', 'the step reads in a read-only transaction');
select is(pg_temp.last_event('suggestions.finished'),
  jsonb_build_object('actor_id', actors.actor_of(:'n_id')),
  'finishing emits suggestions.finished with the actor id only');
select is(pg_temp.as_account(:'n_id', 'select api.finish_suggestions()::text'), '',
  'finishing again is fine');
select is((select count(*)::integer from kernel.domain_events
           where event_type = 'suggestions.finished'), 1, 'and emits nothing new');
select is(pg_temp.as_account(:'m_id', 'select api.suggestions_due()::text'), 'true',
  'another member still has the step to do');
select is(pg_temp.as_account(:'s_id', 'select api.finish_suggestions()::text'), 'kv:suspended',
  'a suspended member may not finish it');
select is((select count(*)::integer from feed.suggestions_done where account_id = :'s_id'), 0,
  'and no done row is written for them');

-- Who may call ------------------------------------------------------------------------------
select is(
  pg_temp.list(:'gate_id') || '|' ||
  pg_temp.as_account(:'gate_id', 'select api.suggestions_due()::text') || '|' ||
  pg_temp.as_account(:'gate_id', 'select api.finish_suggestions()::text'),
  'kv:not_active|kv:not_active|kv:not_active',
  'an account still in the gate may not read the list or the step, or finish it');
select is(pg_temp.as_account(:'m_id', format(
    'select count(*)::text from feed.get_suggestions(%L)', :'m_id')),
  'permission denied for schema feed', 'members cannot call the module functions');
select is(pg_temp.as_account(:'m_id', 'select count(*)::text from feed.feed_suggestions'),
  'permission denied for schema feed', 'nor read the table');

create function pg_temp.as_nobody(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  perform set_config('role', 'authenticated', true);
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;
select is(pg_temp.as_nobody('select count(*)::text from api.get_suggestions()') || '|' ||
  pg_temp.as_nobody('select api.set_suggestions(''[]'')::text') || '|' ||
  pg_temp.as_nobody('select api.finish_suggestions()::text') || '|' ||
  pg_temp.as_nobody('select api.suggestions_due()::text'),
  'kv:unauthenticated|kv:unauthenticated|kv:unauthenticated|kv:unauthenticated',
  'a caller with no account is refused by all four');
select ok(not has_function_privilege('anon', 'api.get_suggestions()', 'execute'),
  'anon may not read the list');
select ok(not has_function_privilege('anon', 'api.set_suggestions(jsonb)', 'execute'),
  'anon may not set it');
select ok(not has_function_privilege('anon', 'api.finish_suggestions()', 'execute')
  and not has_function_privilege('anon', 'api.suggestions_due()', 'execute'),
  'anon may not read or finish the step');
select ok(not has_function_privilege('public', 'api.set_suggestions(jsonb)', 'execute'),
  'public may not set the list');
select ok(exists (select from kernel.write_rpcs where object = 'api.finish_suggestions()'),
  'finish_suggestions is registered as a write');
select ok((select relrowsecurity from pg_class where oid = 'feed.feed_suggestions'::regclass)
  and (select relrowsecurity from pg_class where oid = 'feed.suggestions_done'::regclass),
  'both tables have RLS on');
select ok(not has_table_privilege('authenticated', 'feed.feed_suggestions', 'select')
  and not has_table_privilege('authenticated', 'feed.suggestions_done', 'select'),
  'members have no grant on either table');

select * from finish();
rollback;

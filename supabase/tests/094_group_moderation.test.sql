-- K89: group-scoped moderation. Organizers decide in their own group only; a
-- group's cases show in its queue and the global queue; a global moderator
-- reopens a closed case; the log keeps who acted and in which scope.
begin;
select plan(31);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.act(account uuid, target jsonb, action text, note text,
                            until timestamptz default null) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select api.act(%L, %L, %L, %L)::text', target, action, note, until)) $$;
create function pg_temp.c(id uuid) returns jsonb language sql as $$
  select jsonb_build_object('case_id', id) $$;
create function pg_temp.s(t text, id uuid) returns jsonb language sql as $$
  select jsonb_build_object('subject_type', t, 'subject_id', id) $$;
-- Whether a case is in a queue (the error, if the queue is refused).
create function pg_temp.in_queue(account uuid, kind text, scope uuid, id uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select (count(*) filter (where case_id = %L) > 0)::text from api.list_queue(%L, %L)',
    id, kind, scope)) $$;
create function pg_temp.case_of(id uuid) returns uuid language sql as $$
  select case_id from moderation.cases where subject_id = id
  order by state = 'open' desc, opened_at desc limit 1 $$;
create function pg_temp.report(account uuid, t text, id uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select ''reported'' from (select api.report(%L, %L, ''spam'', null)) x', t, id)) $$;

-- Author a, organizer o of group g, moderator m, reporters r and r2, viewer v,
-- admin ad. a posts in g, in h (not o's) and outside any group.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset r_
select tests.make_member() as id \gset r2_
select tests.make_member() as id \gset v_
select tests.make_member() as id \gset ad_
insert into identity.roles (account_id, role) values (:'m_id', 'moderator'), (:'ad_id', 'admin');
insert into groups.groups (name, visibility, join_policy)
values ('Porch', 'public', 'open') returning group_id as id \gset g_
insert into groups.groups (name, visibility, join_policy)
values ('Yard', 'public', 'open') returning group_id as id \gset h_
insert into groups.memberships (group_id, actor_id, role) values
  (:'g_id', actors.actor_of(:'o_id'), 'organizer'),
  (:'g_id', actors.actor_of(:'a_id'), 'member'),
  (:'h_id', actors.actor_of(:'a_id'), 'member');

select pg_temp.as_account(:'a_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''porch post'', "group" => %L)', actors.actor_of(:'a_id'), :'g_id')) as id \gset gp_
select pg_temp.as_account(:'a_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''yard post'', "group" => %L)', actors.actor_of(:'a_id'), :'h_id')) as id \gset hp_
select pg_temp.as_account(:'a_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''everyone post'')', actors.actor_of(:'a_id'))) as id \gset ep_
select pg_temp.as_account(:'a_id', format(
  'select comment_id::text from api.add_comment(post => %L, text => ''porch comment'', acting_as => %L)',
  :'gp_id', actors.actor_of(:'a_id'))) as id \gset gc_
select pg_temp.as_account(:'a_id', format(
  'select comment_id::text from api.add_comment(post => %L, text => ''yard comment'', acting_as => %L)',
  :'hp_id', actors.actor_of(:'a_id'))) as id \gset hc_

-- Outside their group ------------------------------------------------------------------

select is(
  array[pg_temp.act(:'o_id', pg_temp.s('post', :'hp_id'), 'hide', 'off topic'),
        pg_temp.act(:'o_id', pg_temp.s('comment', :'hc_id'), 'hide', 'off topic'),
        pg_temp.act(:'o_id', pg_temp.s('post', :'ep_id'), 'hide', 'off topic'),
        pg_temp.act(:'o_id', pg_temp.s('post', :'hp_id'), 'restore', 'fine')],
  array_fill('kv:forbidden'::text, array[4]),
  'an organizer cannot hide or restore a post or comment outside their group');
select is((select count(*)::integer from moderation.actions where actor_account_id = :'o_id'), 0,
  'and nothing is logged');

select ok(pg_temp.act(:'o_id', pg_temp.s('comment', :'gc_id'), 'hide', 'rude') ~ '^\d+$',
  'an organizer hides a comment in their group, with no report');
select ok(pg_temp.act(:'o_id', pg_temp.s('comment', :'gc_id'), 'restore', 'fine after all') ~ '^\d+$',
  'and restores it');

-- Both queues --------------------------------------------------------------------------

select pg_temp.report(:'r_id', 'post', :'gp_id') as done \gset
select pg_temp.report(:'r_id', 'comment', :'gc_id') as done \gset
select pg_temp.report(:'r_id', 'post', :'hp_id') as done \gset
select pg_temp.report(:'r_id', 'post', :'ep_id') as done \gset
select pg_temp.case_of(:'gp_id') as id \gset gpc_
select pg_temp.case_of(:'gc_id') as id \gset gcc_
select pg_temp.case_of(:'hp_id') as id \gset hpc_
select pg_temp.case_of(:'ep_id') as id \gset epc_

select is(
  array[pg_temp.in_queue(:'m_id', 'global', null, :'gpc_id'),
        pg_temp.in_queue(:'m_id', 'global', null, :'gcc_id'),
        pg_temp.in_queue(:'m_id', 'global', null, :'hpc_id'),
        pg_temp.in_queue(:'m_id', 'global', null, :'epc_id')],
  array_fill('true'::text, array[4]),
  'the global queue lists group cases as well as global ones');
select is(
  array[pg_temp.in_queue(:'o_id', 'group', :'g_id', :'gpc_id'),
        pg_temp.in_queue(:'o_id', 'group', :'g_id', :'gcc_id'),
        pg_temp.in_queue(:'o_id', 'group', :'g_id', :'hpc_id'),
        pg_temp.in_queue(:'o_id', 'group', :'g_id', :'epc_id')],
  array['true', 'true', 'false', 'false'],
  'a group''s queue lists only its own cases');
select is(
  array[pg_temp.in_queue(:'m_id', 'group', :'g_id', :'gpc_id'),
        pg_temp.in_queue(:'m_id', 'group', :'g_id', :'epc_id')],
  array['true', 'false'], 'as it does for a moderator');
select is(pg_temp.in_queue(:'o_id', 'global', null, :'gpc_id'), 'kv:forbidden',
  'an organizer still cannot read the global queue');

-- An organizer decides, at group scope ---------------------------------------------------

select ok(pg_temp.act(:'o_id', pg_temp.c(:'gpc_id'), 'hide', 'off topic') ~ '^\d+$',
  'an organizer hides the reported post');
select is(
  (select state || ':' || (closed_at is not null) from moderation.cases where case_id = :'gpc_id'),
  'resolved:true', 'which closes the case');
select is(
  array[pg_temp.in_queue(:'o_id', 'group', :'g_id', :'gpc_id'),
        pg_temp.in_queue(:'m_id', 'global', null, :'gpc_id')],
  array['false', 'false'], 'it leaves both queues');
select is(
  (select row(actor_account_id, scope_kind, scope_id, action, case_id)::text
   from moderation.actions where case_id = :'gpc_id'),
  row(:'o_id'::uuid, 'group', :'g_id'::uuid, 'hide', :'gpc_id'::uuid)::text,
  'the log says the organizer acted, in the group''s scope');

-- A moderator reopens it ------------------------------------------------------------------

select is(pg_temp.act(:'o_id', pg_temp.c(:'gpc_id'), 'reopen', 'second look'), 'kv:forbidden',
  'an organizer cannot reopen a case');
select is(
  array[pg_temp.act(:'m_id', pg_temp.c(:'gpc_id'), 'reopen', ' '),
        pg_temp.act(:'m_id', pg_temp.c(:'gpc_id'), 'reopen', 'look', now() + interval '1 day'),
        pg_temp.act(:'m_id', pg_temp.s('post', :'gp_id'), 'reopen', 'look'),
        pg_temp.act(:'m_id', pg_temp.c(:'epc_id'), 'reopen', 'look')],
  array_fill('kv:invalid'::text, array[4]),
  'a reopen needs a note, no end, a case, and the case closed');
select ok(pg_temp.act(:'m_id', pg_temp.c(:'gpc_id'), 'reopen', 'second look') ~ '^\d+$',
  'a moderator reopens the organizer''s decision');
select is(
  (select state || ':' || (closed_at is null) from moderation.cases where case_id = :'gpc_id'),
  'open:true', 'the case is open again');
select is(
  array[pg_temp.in_queue(:'o_id', 'group', :'g_id', :'gpc_id'),
        pg_temp.in_queue(:'m_id', 'global', null, :'gpc_id')],
  array['true', 'true'], 'and back in both queues');
select isnt(
  pg_temp.as_account(:'v_id', format(
    'select coalesce(unavailable, ''post'') from api.get_post(%L)', :'gp_id')),
  'post', 'reopening changes nothing on the post: it stays hidden');
select is(
  (select row(actor_account_id, scope_kind, scope_id, action, case_id)::text
   from moderation.actions where case_id = :'gpc_id' and action = 'reopen'),
  row(:'m_id'::uuid, 'global', null::uuid, 'reopen', :'gpc_id'::uuid)::text,
  'the log says the moderator reopened it, at global scope');
select is(
  (select payload from kernel.domain_events where event_type = 'case.reopened'),
  jsonb_build_object(
    'case_id', :'gpc_id'::uuid,
    'action_id', (select action_id from moderation.actions
                  where case_id = :'gpc_id' and action = 'reopen'),
    'scope_kind', 'group', 'scope_id', :'g_id'::uuid),
  'and emits case.reopened with ids only');

-- The organizer sees the whole history, with who acted and where.
select is(
  pg_temp.as_account(:'o_id', format(
    'select string_agg((a ->> ''action'') || '':'' || (a ->> ''scope_kind'') || '':''
                       || (a ->> ''by_actor_id''), '' '' order by ord)
     from jsonb_array_elements(api.get_case(%L) -> ''actions'') with ordinality x (a, ord)',
    :'gpc_id')),
  format('hide:group:%s reopen:global:%s', actors.actor_of(:'o_id'), actors.actor_of(:'m_id')),
  'get_case lists each action with its scope and who took it');
select is(
  pg_temp.as_account(:'ad_id', format(
    'select string_agg(action || '':'' || scope_kind || '':'' || by_account_id, '' ''
                       order by action_id)
     from api.list_actions(jsonb_build_object(''scope_id'', %L::uuid))', :'g_id')),
  format('hide:group:%s restore:group:%s hide:group:%s', :'o_id', :'o_id', :'o_id'),
  'an admin filters the log by the group''s scope');

-- The organizer decides again: the last hide was theirs, so they may restore it.
select ok(pg_temp.act(:'o_id', pg_temp.c(:'gpc_id'), 'restore', 'on topic') ~ '^\d+$',
  'the organizer decides the reopened case');
select is((select state from moderation.cases where case_id = :'gpc_id'), 'resolved',
  'and it closes again');

-- A dismissed group case reopens to its scope; not while a newer case is open.
select ok(pg_temp.act(:'o_id', pg_temp.c(:'gcc_id'), 'dismiss', 'not spam') ~ '^\d+$',
  'an organizer dismisses a case');
select is((select state from moderation.cases where case_id = :'gcc_id'), 'dismissed',
  'it is dismissed at group scope');
select pg_temp.report(:'r2_id', 'comment', :'gc_id') as done \gset
select isnt(pg_temp.case_of(:'gc_id'), :'gcc_id'::uuid, 'a new report opens a new case');
select is(pg_temp.act(:'m_id', pg_temp.c(:'gcc_id'), 'reopen', 'look again'), 'kv:invalid',
  'the old one cannot reopen while the new one is open');

-- A global moderator's hide is still theirs to undo.
select ok(pg_temp.act(:'m_id', pg_temp.c(:'hpc_id'), 'hide', 'spam') ~ '^\d+$',
  'a moderator hides a post in a group');
select ok(pg_temp.act(:'m_id', pg_temp.c(:'hpc_id'), 'reopen', 'check again') ~ '^\d+$',
  'and reopens their own decision');
select is(
  (select string_agg(scope_kind, ' ' order by action_id) from moderation.actions
   where case_id = :'hpc_id'),
  'global global', 'both logged at global scope');

select * from finish();
rollback;

-- K87: moderation actions, the append-only log, sanctions, and the queue reads.
begin;
select plan(68);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
-- As a caller with no account (claims without a sub).
create function pg_temp.as_nobody(sql text) returns text language plpgsql as $$
declare result text;
begin
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;

-- Act on a case ({"case_id"}) or a subject ({"subject_type", "subject_id"}):
-- the action id, or the error.
create function pg_temp.act(account uuid, target jsonb, action text, note text,
                            until timestamptz default null) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select api.act(%L, %L, %L, %L)::text', target, action, note, until)) $$;
create function pg_temp.c(id uuid) returns jsonb language sql as $$
  select jsonb_build_object('case_id', id) $$;
create function pg_temp.s(t text, id uuid) returns jsonb language sql as $$
  select jsonb_build_object('subject_type', t, 'subject_id', id) $$;
-- The case ids in a queue, oldest first, or the error.
create function pg_temp.queue(account uuid, kind text, scope uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(string_agg(case_id::text, '' '' order by opened_at, case_id), '''')
     from api.list_queue(%L, %L)', kind, scope)) $$;
create function pg_temp.get_case(account uuid, id uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select api.get_case(%L)::text', id)) $$;
-- What a viewer gets: the post through get_post, a comment through
-- list_comments, a profile through actor_view.
create function pg_temp.sees_post(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(unavailable, ''post'') from api.get_post(%L)', post)) $$;
create function pg_temp.sees_comment(account uuid, post uuid, cmt uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select count(*)::text from api.list_comments(%L) where comment_id = %L', post, cmt)) $$;
create function pg_temp.sees_actor(account uuid, actor uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select count(*)::text from api.actor_view where actor_id = %L', actor)) $$;
create function pg_temp.events(kind text) returns integer language sql as $$
  select count(*)::integer from kernel.domain_events where event_type = kind $$;
create function pg_temp.case_of(id uuid) returns uuid language sql as $$
  select case_id from moderation.cases where subject_id = id order by opened_at desc limit 1 $$;

-- People: author a, reporter r, viewer v, organizer o of group g, moderator m,
-- a plain member x, t whose profile gets hidden, a second author b in g, and
-- an admin ad.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset ad_
insert into identity.roles (account_id, role) values (:'ad_id', 'admin');
select tests.make_member() as id \gset r_
select tests.make_member() as id \gset v_
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset x_
select tests.make_member() as id \gset t_
insert into identity.roles (account_id, role) values (:'m_id', 'moderator');
insert into groups.groups (name, visibility, join_policy)
values ('Porch', 'public', 'open') returning group_id as id \gset g_
insert into groups.groups (name, visibility, join_policy)
values ('Yard', 'public', 'open') returning group_id as id \gset h_
insert into groups.memberships (group_id, actor_id, role) values
  (:'g_id', actors.actor_of(:'o_id'), 'organizer'),
  (:'g_id', actors.actor_of(:'a_id'), 'member'),
  (:'g_id', actors.actor_of(:'b_id'), 'member'),
  (:'h_id', actors.actor_of(:'a_id'), 'member');

select pg_temp.as_account(:'a_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''global post'')', actors.actor_of(:'a_id'))) as id \gset gp_
select pg_temp.as_account(:'a_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''porch post'', "group" => %L)', actors.actor_of(:'a_id'), :'g_id')) as id \gset grp_
select pg_temp.as_account(:'a_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''yard post'', "group" => %L)', actors.actor_of(:'a_id'), :'h_id')) as id \gset hp_
select pg_temp.as_account(:'m_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''moderator post'')', actors.actor_of(:'m_id'))) as id \gset mp_
select pg_temp.as_account(:'o_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''organizer post'', "group" => %L)', actors.actor_of(:'o_id'), :'g_id')) as id \gset op_
select pg_temp.as_account(:'b_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''second porch post'', "group" => %L)', actors.actor_of(:'b_id'), :'g_id')) as id \gset bp_
select pg_temp.as_account(:'b_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''third porch post'', "group" => %L)', actors.actor_of(:'b_id'), :'g_id')) as id \gset bq_
select pg_temp.as_account(:'ad_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''admin post'')', actors.actor_of(:'ad_id'))) as id \gset adp_
select pg_temp.as_account(:'a_id', format(
  'select comment_id::text from api.add_comment(post => %L, text => ''a comment'', acting_as => %L)',
  :'gp_id', actors.actor_of(:'a_id'))) as id \gset cm_

select string_agg(pg_temp.as_account(:'r_id', format(
  'select ''reported'' from (select api.report(%L, %L, ''spam'', ''looks like spam'')) x', t, id)),
  ' ') as reports
from (values ('post', :'gp_id'::uuid), ('post', :'grp_id'::uuid), ('post', :'hp_id'::uuid),
             ('post', :'mp_id'::uuid), ('comment', :'cm_id'::uuid), ('post', :'op_id'::uuid),
             ('post', :'bq_id'::uuid)) v (t, id) \gset
select pg_temp.case_of(:'gp_id') as id \gset gpc_
select pg_temp.case_of(:'grp_id') as id \gset grpc_
select pg_temp.case_of(:'hp_id') as id \gset hpc_
select pg_temp.case_of(:'mp_id') as id \gset mpc_
select pg_temp.case_of(:'cm_id') as id \gset cmc_
select pg_temp.case_of(:'op_id') as id \gset opc_
select pg_temp.case_of(:'bq_id') as id \gset bqc_
-- The global post's case is the oldest.
update moderation.cases set opened_at = now() - interval '1 hour' where case_id = :'gpc_id';

-- Queue reads -------------------------------------------------------------------------

select is(pg_temp.queue(:'m_id', 'global', null),
  (select string_agg(case_id::text, ' ' order by opened_at, case_id) from moderation.cases
   where state = 'open' and case_id <> :'mpc_id'),
  'a moderator lists the global queue, oldest first (group cases too, K89), without their own post''s case');
select cmp_ok(
  pg_temp.as_account(:'m_id', format(
    'select wait_seconds::text from api.list_queue(''global'', null) where case_id = %L', :'gpc_id'))
    ::integer, '>=', 3600, 'with how long each case has waited');
select ok(strpos(pg_temp.queue(:'o_id', 'group', :'g_id'), :'grpc_id') > 0,
  'an organizer lists their group''s queue');
select is(pg_temp.queue(:'o_id', 'global', null), 'kv:forbidden', 'but not the global queue');
select is(pg_temp.queue(:'o_id', 'group', :'h_id'), 'kv:forbidden', 'nor another group''s');
select is(pg_temp.queue(:'x_id', 'group', :'g_id'), 'kv:forbidden', 'a member reads no queue');

select is(pg_temp.get_case(:'m_id', :'gpc_id')::jsonb #>> '{evidence,0,snapshot,text}', 'global post',
  'get_case gives the evidence');
select is(pg_temp.get_case(:'m_id', :'gpc_id')::jsonb #>> '{reports,0,reason}', 'spam',
  'and the reports with their reason');
select is(pg_temp.get_case(:'m_id', :'gpc_id')::jsonb #>> '{reports,0,note}', 'looks like spam',
  'and note');
select is((pg_temp.get_case(:'m_id', :'gpc_id')::jsonb #>> '{reports,0,reporter_actor_id}')::uuid,
  actors.actor_of(:'r_id'), 'a moderator sees who reported');
select ok(not (pg_temp.get_case(:'o_id', :'grpc_id')::jsonb -> 'reports' -> 0 ? 'reporter_actor_id'),
  'an organizer does not');
select is(
  array[pg_temp.get_case(:'m_id', :'mpc_id'), pg_temp.get_case(:'o_id', :'opc_id')],
  array['kv:forbidden', 'kv:forbidden'],
  'nobody reads the case about their own post, moderator or organizer');
select is(pg_temp.get_case(:'x_id', :'gpc_id'), 'kv:forbidden', 'a member cannot read a case');
select is(
  array[pg_temp.as_nobody(format('select api.act(%L, ''hide'', ''spam'')::text', pg_temp.c(:'gpc_id'))),
        pg_temp.as_nobody('select count(*)::text from api.list_queue(''global'')'),
        pg_temp.as_nobody(format('select api.get_case(%L)::text', :'gpc_id'))],
  array_fill('kv:unauthenticated'::text, array[3]), 'act, list_queue and get_case need an account');
select ok(
  not has_function_privilege('anon', 'api.act(jsonb,text,text,timestamptz)', 'execute')
  and not has_function_privilege('anon', 'api.list_queue(text,uuid,text)', 'execute')
  and not has_function_privilege('anon', 'api.get_case(uuid)', 'execute'),
  'visitors cannot call them');
select is(pg_temp.get_case(:'o_id', :'gpc_id'), 'kv:forbidden',
  'an organizer cannot read a case outside their group');

-- Authority ---------------------------------------------------------------------------

select is(pg_temp.act(:'x_id', pg_temp.c(:'gpc_id'), 'hide', 'spam'), 'kv:forbidden',
  'a non-moderator cannot act at global scope');
select is(pg_temp.act(:'o_id', pg_temp.c(:'gpc_id'), 'hide', 'spam'), 'kv:forbidden',
  'an organizer cannot act at global scope');
select is(pg_temp.act(:'o_id', pg_temp.c(:'hpc_id'), 'hide', 'spam'), 'kv:forbidden',
  'nor in a group they do not organize');
select is(
  array[pg_temp.act(:'o_id', pg_temp.c(:'grpc_id'), 'warn', 'spam'),
        pg_temp.act(:'o_id', pg_temp.c(:'grpc_id'), 'suspend', 'spam', now() + interval '1 day')],
  array['kv:forbidden', 'kv:forbidden'], 'an organizer cannot warn or suspend');
select is(
  array[pg_temp.act(:'m_id', pg_temp.c(:'gpc_id'), 'hide', '  '),
        pg_temp.act(:'m_id', pg_temp.c(:'gpc_id'), 'shout', 'spam'),
        pg_temp.act(:'m_id', pg_temp.c(gen_random_uuid()), 'hide', 'spam'),
        pg_temp.act(:'m_id', pg_temp.c(:'gpc_id'), 'hide', 'spam', now() + interval '1 day')],
  array['kv:invalid', 'kv:invalid', 'kv:not_found', 'kv:invalid'],
  'a note is required, the action known, the case real, and until only for a suspension');
select is(
  array[pg_temp.act(:'m_id', '[]', 'hide', 'spam'),
        pg_temp.act(:'m_id', '{"case_id": "nope"}', 'hide', 'spam'),
        pg_temp.act(:'m_id', '{"subject_type": "post", "subject_id": "nope"}', 'hide', 'spam'),
        pg_temp.act(:'m_id', pg_temp.s('planet', gen_random_uuid()), 'hide', 'spam')],
  array_fill('kv:invalid'::text, array[4]),
  'the target is an object with a real uuid and a known subject type');
select is(
  array[pg_temp.act(:'m_id', pg_temp.c(:'mpc_id'), 'hide', 'mine'),
        pg_temp.act(:'o_id', pg_temp.c(:'opc_id'), 'hide', 'mine'),
        pg_temp.act(:'o_id', pg_temp.s('post', :'op_id'), 'dismiss', 'mine')],
  array_fill('kv:forbidden'::text, array[3]),
  'nobody acts on their own post, moderator or organizer');

-- A suspended moderator, and one who no longer participates, are refused.
select tests.make_member() as id \gset ms_
select tests.make_member() as id \gset mn_
insert into identity.roles (account_id, role) values (:'ms_id', 'moderator'), (:'mn_id', 'moderator');
insert into moderation.sanctions (account_id, kind, until)
values (:'ms_id', 'suspension', now() + interval '1 day');
select identity.advance(:'mn_id', 'request_deletion') as done \gset
select is(
  array[pg_temp.act(:'ms_id', pg_temp.c(:'gpc_id'), 'hide', 'spam'),
        pg_temp.act(:'mn_id', pg_temp.c(:'gpc_id'), 'hide', 'spam')],
  array['kv:suspended', 'kv:not_active'], 'admit refuses a suspended or departed moderator');

-- Hide and restore --------------------------------------------------------------------

select is(pg_temp.sees_post(:'v_id', :'gp_id'), 'post', 'before: a member sees the post');
select ok(pg_temp.act(:'m_id', pg_temp.c(:'gpc_id'), 'hide', 'spam') ~ '^\d+$',
  'a moderator hides a reported post');
select isnt(pg_temp.sees_post(:'v_id', :'gp_id'), 'post', 'hiding removes the post from get_post');
select is((select count(*)::integer from kernel.domain_events
           where event_type = 'content.hidden' and payload ->> 'subject_id' = :'gp_id'), 1,
  'and emits content.hidden');
select is((select state from moderation.cases where case_id = :'gpc_id'), 'resolved',
  'the case is resolved');
select ok(strpos(pg_temp.queue(:'m_id', 'global', null), :'gpc_id') = 0,
  'and leaves the queue at once');
select is(
  (select row(actor_account_id, scope_kind, action, subject_type, case_id, note)::text
   from moderation.actions where subject_id = :'gp_id'),
  row(:'m_id'::uuid, 'global', 'hide', 'post', :'gpc_id'::uuid, 'spam')::text,
  'the log records who, where, what, which case and why');
select is(pg_temp.get_case(:'m_id', :'gpc_id')::jsonb #>> '{actions,0,action}', 'hide',
  'get_case shows past actions');

select ok(pg_temp.act(:'m_id', pg_temp.s('post', :'gp_id'), 'restore', 'appeal upheld') ~ '^\d+$',
  'a moderator restores the post');
select is(pg_temp.sees_post(:'v_id', :'gp_id'), 'post', 'restoring brings it back');
select is((select count(*)::integer from kernel.domain_events
           where event_type = 'content.restored' and payload ->> 'subject_id' = :'gp_id'), 1,
  'and emits content.restored');

select pg_temp.act(:'m_id', pg_temp.c(:'cmc_id'), 'hide', 'spam') as done \gset
select is(pg_temp.sees_comment(:'v_id', :'gp_id', :'cm_id'), '0',
  'hiding a comment removes it from list_comments');
select pg_temp.act(:'m_id', pg_temp.s('comment', :'cm_id'), 'restore', 'fine') as done \gset
select is(pg_temp.sees_comment(:'v_id', :'gp_id', :'cm_id'), '1', 'restoring brings it back');

select pg_temp.act(:'m_id', pg_temp.s('profile', actors.actor_of(:'t_id')), 'hide', 'fake') as done \gset
select is(pg_temp.sees_actor(:'v_id', actors.actor_of(:'t_id')), '0',
  'hiding a profile removes it from actor_view');
select pg_temp.act(:'m_id', pg_temp.s('profile', actors.actor_of(:'t_id')), 'restore', 'ok') as done \gset
select is(pg_temp.sees_actor(:'v_id', actors.actor_of(:'t_id')), '1', 'restoring brings it back');

select ok(pg_temp.act(:'o_id', pg_temp.c(:'grpc_id'), 'hide', 'off topic') ~ '^\d+$',
  'an organizer hides a post in their group');
select is(
  array[strpos(pg_temp.queue(:'o_id', 'group', :'g_id'), :'grpc_id')::text,
        (select scope_kind || ':' || scope_id from moderation.actions where subject_id = :'grp_id')],
  array['0', 'group:' || :'g_id'], 'it leaves the group queue, logged in the group''s scope');
select ok(pg_temp.act(:'o_id', pg_temp.s('post', :'grp_id'), 'restore', 'on topic after all') ~ '^\d+$',
  'an organizer restores a post in their group');
select ok(pg_temp.act(:'o_id', pg_temp.c(:'bqc_id'), 'dismiss', 'not spam here') ~ '^\d+$',
  'and dismisses a case in it');

-- A global moderator's hide in a group is logged at global scope, and only
-- global authority restores it.
select ok(pg_temp.act(:'m_id', pg_temp.s('post', :'bp_id'), 'hide', 'spam ring') ~ '^\d+$',
  'a moderator hides a group post');
select is(
  array[(select scope_kind from moderation.actions where subject_id = :'bp_id'),
        pg_temp.act(:'o_id', pg_temp.s('post', :'bp_id'), 'restore', 'looks fine')],
  array['global', 'kv:forbidden'], 'logged at global scope, the organizer cannot restore it');

-- Dismiss -----------------------------------------------------------------------------

select ok(pg_temp.act(:'m_id', pg_temp.c(:'hpc_id'), 'dismiss', 'not spam') ~ '^\d+$',
  'a moderator dismisses a case');
select is(
  array[(select state from moderation.cases where case_id = :'hpc_id'),
        pg_temp.sees_post(:'v_id', :'hp_id'), pg_temp.queue(:'m_id', 'group', :'h_id')],
  array['dismissed', 'post', ''], 'dismissing closes the case without hiding');
select is(pg_temp.act(:'m_id', pg_temp.c(:'hpc_id'), 'dismiss', 'again'), 'kv:already_decided',
  'a closed case cannot be dismissed again');
select is(pg_temp.act(:'m_id', pg_temp.s('post', :'hp_id'), 'dismiss', 'again'), 'kv:invalid',
  'dismiss takes a case, not a subject');

-- Sanctions ---------------------------------------------------------------------------

select ok(pg_temp.act(:'m_id', pg_temp.c(:'cmc_id'), 'warn', 'spam twice') ~ '^\d+$',
  'a moderator warns the author');
select is(
  (select row(kind, until, case_id)::text from moderation.sanctions where account_id = :'a_id'),
  row('warning', null::timestamptz, :'cmc_id'::uuid)::text, 'a warning is a sanction on the case');
select is(
  array[pg_temp.act(:'m_id', pg_temp.c(:'cmc_id'), 'suspend', 'spam', null),
        pg_temp.act(:'m_id', pg_temp.c(:'cmc_id'), 'suspend', 'spam', now() - interval '1 day'),
        pg_temp.act(:'m_id', pg_temp.c(:'mpc_id'), 'warn', 'myself')],
  array['kv:invalid', 'kv:invalid', 'kv:forbidden'],
  'a suspension needs a future end, and nobody sanctions themselves');
select is(
  array[pg_temp.act(:'m_id', pg_temp.s('post', :'adp_id'), 'warn', 'rude'),
        pg_temp.act(:'m_id', pg_temp.s('post', :'adp_id'), 'suspend', 'rude', now() + interval '1 day')],
  array['kv:forbidden', 'kv:forbidden'], 'an admin is not warned or suspended');
select ok(pg_temp.act(:'m_id', pg_temp.c(:'cmc_id'), 'suspend', 'spam', now() + interval '3 days')
  ~ '^\d+$', 'a moderator suspends the author');
select is(
  array[(select access_state from identity.accounts where account_id = :'a_id'),
        pg_temp.as_account(:'a_id', 'select (moderation.admit(''follow'')).reason_code')],
  array['suspended', 'suspended'], 'the account is suspended and admit says so');
select is(pg_temp.events('sanction.created'), 2, 'each sanction emits sanction.created');

-- The suspension ends (it began two days ago): while another is current the
-- sweep leaves the account alone; once none is, it reinstates it.
update identity.accounts set state_changed_at = now() - interval '2 days' where account_id = :'a_id';
update moderation.sanctions set starts_at = now() - interval '2 days', until = now() - interval '1 day'
where account_id = :'a_id' and kind = 'suspension';
insert into moderation.sanctions (account_id, kind, starts_at, until)
values (:'a_id', 'suspension', now() - interval '2 days', now() + interval '1 day');
select is(
  array[moderation.end_suspensions()::text,
        (select access_state from identity.accounts where account_id = :'a_id')],
  array['0', 'suspended'], 'the sweep leaves an account alone while a suspension is current');
update moderation.sanctions set until = now() - interval '1 hour'
where account_id = :'a_id' and kind = 'suspension' and until > now();
select is(moderation.end_suspensions(), 1, 'the sweep reinstates one account');
select is(
  array[(select access_state from identity.accounts where account_id = :'a_id'),
        (select payload::text from kernel.domain_events where event_type = 'suspension.ended')],
  array['active', jsonb_build_object('account_id', :'a_id'::uuid)::text],
  'whose suspension has ended, and emits suspension.ended');
-- Suspended again, but not by a sanction: the sweep leaves it alone.
select identity.advance(:'a_id', 'suspend') as done \gset
select is(
  array[moderation.end_suspensions()::text,
        (select access_state from identity.accounts where account_id = :'a_id')],
  array['0', 'suspended'], 'an account not suspended by a sanction stays suspended');

select ok(not exists (
    select from kernel.domain_events e join moderation.actions a on length(a.note) >= 4
      and strpos(e.payload::text, a.note) > 0
    where e.event_type in ('content.hidden', 'content.restored', 'case.closed',
                           'sanction.created', 'suspension.ended'))
  and not exists (select from kernel.domain_events e where e.payload ? 'note'
                  and e.event_type in ('content.hidden', 'content.restored', 'case.closed',
                                       'sanction.created', 'suspension.ended')),
  'event payloads carry ids, never the note');

-- The log is append-only ---------------------------------------------------------------

select ok(
  not has_table_privilege('authenticated', 'moderation.actions', 'update')
    and not has_table_privilege('authenticated', 'moderation.actions', 'delete')
    and not has_table_privilege('service_role', 'moderation.actions', 'update')
    and not has_table_privilege('service_role', 'moderation.actions', 'delete')
    and not has_table_privilege('anon', 'moderation.actions', 'delete'),
  'no role is granted update or delete on the log');
select throws_ok($$update moderation.actions set note = 'changed'$$, 'kv:append_only',
  'even the owner cannot update a log row');
select throws_ok($$delete from moderation.actions$$, 'kv:append_only',
  'nor delete one');
select throws_ok($$truncate moderation.actions$$, 'kv:append_only', 'nor truncate the log');
delete from identity.accounts where account_id = :'o_id';
select is(
  (select row(actor_account_id, action)::text from moderation.actions
   where subject_id = :'grp_id' and action = 'hide'),
  row(null::uuid, 'hide')::text, 'when the actor''s account is purged, the row stays without it');

-- The queue pages 30 at a time.
insert into groups.groups (name, visibility, join_policy)
values ('Field', 'public', 'open') returning group_id as id \gset f_
insert into moderation.cases (subject_type, subject_id, scope_kind, scope_id, opened_at)
select 'post', gen_random_uuid(), 'group', :'f_id', now() - make_interval(mins => n)
from generate_series(1, 31) n;
select pg_temp.as_account(:'m_id', format(
  'select string_agg(coalesce(next_cursor, ''-''), '' '' order by opened_at) || ''|'' || count(*)
   from api.list_queue(''group'', %L)', :'f_id')) as page1 \gset
select split_part(split_part(:'page1', '|', 1), ' ', 30) as cur \gset
select is(
  array[split_part(:'page1', '|', 2),
        (select count(*)::text from regexp_split_to_table(split_part(:'page1', '|', 1), ' ') x
         where x <> '-')],
  array['30', '1'], 'the first page has 30 cases, the last with a cursor');
select is(
  pg_temp.as_account(:'m_id', format(
    'select count(*)::text || '':'' || count(next_cursor) || '':'' || min(case_id::text)
     from api.list_queue(''group'', %L, %L)', :'f_id', :'cur')),
  '1:0:' || (select case_id::text from moderation.cases where scope_id = :'f_id'
             order by opened_at desc limit 1),
  'the cursor gives the newest case, with no further cursor');

select * from finish();
rollback;

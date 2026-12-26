-- 0113: a held post or comment leaves the queue published or hidden; nothing else closes
-- its case.
begin;
select plan(33);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.post(account uuid, body text, grp uuid default null) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
       text => %L, "group" => %L)', actors.actor_of(account), body, grp)) $$;
create function pg_temp.case_of(id uuid) returns uuid language sql as $$
  select case_id from moderation.cases where subject_id = id order by opened_at desc, state limit 1 $$;
create function pg_temp.act(account uuid, id uuid, action text, until timestamptz default null)
returns text language sql as $$
  select regexp_replace(pg_temp.as_account(account, format('select api.act(%L, %L, ''A note'', %L)::text',
    jsonb_build_object('case_id', pg_temp.case_of(id)), action, until)), '^\d+$', 'done') $$;
create function pg_temp.edit(account uuid, id uuid, body text) returns text language sql as $$
  select pg_temp.as_account(account, format('select state from api.edit_post(post => %L, text => %L)', id, body)) $$;
-- The subject's state, whether its newest case is open, and what get_case says of it.
create function pg_temp.look(account uuid, id uuid) returns text language sql as $$
  select concat_ws(' ',
    (select state from content.posts where post_id = id
     union all select state from content.comments where comment_id = id),
    (select state from moderation.cases where case_id = pg_temp.case_of(id)),
    pg_temp.as_account(account, format(
      'select case when (api.get_case(%L) ->> ''waiting'')::boolean then ''waits'' else ''-'' end',
      pg_temp.case_of(id)))) $$;

-- a writes, r reports, m moderates, o organizes the group g.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset r_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset o_
insert into identity.roles (account_id, role) values (:'m_id', 'moderator');
insert into groups.groups (name, visibility, join_policy)
values ('Porch', 'public', 'open') returning group_id as id \gset g_
insert into groups.memberships (group_id, actor_id, role) values
  (:'g_id', actors.actor_of(:'o_id'), 'organizer'), (:'g_id', actors.actor_of(:'a_id'), 'member');
insert into moderation.word_filter (term, list) values ('zzheld', 'hold');

-- Dismiss -----------------------------------------------------------------------------

select pg_temp.post(:'a_id', 'zzheld one') as id \gset p1_
select is(pg_temp.look(:'m_id', :'p1_id'), 'held open waits', 'a held post waits in its case');
select is(pg_temp.act(:'m_id', :'p1_id', 'dismiss'), 'kv:conflict', 'which can''t be dismissed');
select is(pg_temp.look(:'m_id', :'p1_id'), 'held open waits', 'and still waits');
select is(pg_temp.act(:'m_id', :'p1_id', 'restore'), 'done', 'a moderator publishes it');
select is(pg_temp.look(:'m_id', :'p1_id'), 'published resolved -', 'and the case closes');

select pg_temp.post(:'a_id', 'zzheld in the group', :'g_id') as id \gset gp_
select is(pg_temp.act(:'o_id', :'gp_id', 'dismiss'), 'kv:conflict', 'an organizer can''t dismiss one either');
select is(pg_temp.act(:'o_id', :'gp_id', 'hide'), 'done', 'they hide it');
select is(pg_temp.look(:'o_id', :'gp_id'), 'held resolved -', 'and the case closes');

select pg_temp.as_account(:'a_id', format(
  'select comment_id::text from api.add_comment(post => %L, text => ''a zzheld comment'', acting_as => %L)',
  :'p1_id', actors.actor_of(:'a_id'))) as id \gset c_
select is(pg_temp.act(:'m_id', :'c_id', 'dismiss'), 'kv:conflict', 'a held comment is the same');
select is(pg_temp.look(:'m_id', :'c_id'), 'held open waits', 'and waits');

-- A warning or a suspension is about the author ---------------------------------------------

select pg_temp.post(:'b_id', 'zzheld two') as id \gset p2_
select is(pg_temp.act(:'m_id', :'p2_id', 'warn'), 'done', 'a moderator warns the author');
select is(pg_temp.look(:'m_id', :'p2_id'), 'held open waits', 'and the post still waits');
select is(pg_temp.act(:'m_id', :'p2_id', 'suspend', now() + interval '1 day'), 'done',
  'then suspends them');
select is(pg_temp.look(:'m_id', :'p2_id'), 'held open waits', 'and it still waits');
select is(
  (select string_agg(action, ' ' order by action_id) from moderation.actions
   where case_id = pg_temp.case_of(:'p2_id')),
  'warn suspend', 'both are on the case''s record');
select is(
  (select count(*)::integer from kernel.domain_events
   where event_type = 'case.closed' and payload ->> 'case_id' = pg_temp.case_of(:'p2_id')::text),
  0, 'and no event says it closed');
select is(
  pg_temp.as_account(:'m_id', format(
    'select (count(*) filter (where case_id = %L))::text from api.list_queue(''global'')',
    pg_temp.case_of(:'p2_id'))), '1', 'it is in the queue');
select is(pg_temp.act(:'m_id', :'p2_id', 'hide'), 'done', 'a moderator hides it');
select is(pg_temp.look(:'m_id', :'p2_id'), 'held resolved -', 'and the case closes');

-- Content that isn't waiting: as before --------------------------------------------------------

select pg_temp.post(:'a_id', 'Plain words') as id \gset p3_
select is(pg_temp.as_account(:'r_id', format(
  'select ''ok'' from (select api.report(''post'', %L, ''spam'')) x', :'p3_id')), 'ok',
  'fixture: a published post is reported');
select is(pg_temp.look(:'m_id', :'p3_id'), 'published open -', 'it isn''t waiting');
select is(pg_temp.edit(:'a_id', :'p3_id', 'zzheld three'), 'held', 'its author edits in a held word');
select is(pg_temp.act(:'m_id', :'p3_id', 'dismiss'), 'kv:conflict',
  'a moderator who read it before is told that it changed');
select is(pg_temp.edit(:'a_id', :'p3_id', 'Clean words'), 'held', 'an edit alone doesn''t publish it');
select is(pg_temp.act(:'m_id', :'p3_id', 'hide'), 'done', 'a moderator hides it');
select is(pg_temp.act(:'m_id', :'p3_id', 'reopen'), 'done', 'and its case reopened');
select is(pg_temp.look(:'m_id', :'p3_id'), 'held open -', 'but a hidden post doesn''t wait');
select is(pg_temp.act(:'m_id', :'p3_id', 'dismiss'), 'done', 'so that case can be dismissed');

select pg_temp.post(:'a_id', 'zzheld four') as id \gset p4_
select pg_temp.as_account(:'a_id', format('select api.delete_post(%L)::text', :'p4_id')) as done \gset
select is(pg_temp.look(:'m_id', :'p4_id'), 'deleted open -', 'a held post its author deleted doesn''t wait');
select is(pg_temp.act(:'m_id', :'p4_id', 'dismiss'), 'done', 'and its case can be dismissed');

select pg_temp.post(:'a_id', 'Plain again') as id \gset p5_
select pg_temp.as_account(:'r_id', format(
  'select ''ok'' from (select api.report(''post'', %L, ''spam'')) x', :'p5_id')) as done \gset
select is(pg_temp.act(:'m_id', :'p5_id', 'warn'), 'done', 'a warning about a published post');
select is(pg_temp.look(:'m_id', :'p5_id'), 'published resolved -', 'closes its case, as before');

select is(moderation.is_waiting('profile', actors.actor_of(:'a_id')), false, 'a profile is never held');

select * from finish();
rollback;

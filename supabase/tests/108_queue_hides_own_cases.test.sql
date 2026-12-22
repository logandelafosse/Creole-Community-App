-- #171: a queue leaves out open cases about the caller's own content, as
-- get_case and act already refuse it. Others still see those cases.
begin;
select plan(7);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.in_queue(account uuid, kind text, scope uuid, id uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select (count(*) filter (where case_id = %L) > 0)::text from api.list_queue(%L, %L)',
    id, kind, scope)) $$;
create function pg_temp.case_of(id uuid) returns uuid language sql as $$
  select case_id from moderation.cases where subject_id = id order by opened_at desc limit 1 $$;
create function pg_temp.report(account uuid, id uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select ''reported'' from (select api.report(''post'', %L, ''spam'', null)) x', id)) $$;
create function pg_temp.post(account uuid, grp uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
       text => ''a post'', "group" => %L)', actors.actor_of(account), grp)) $$;

-- Organizer o of group g, member a, moderator m, admin ad, reporter r.
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset ad_
select tests.make_member() as id \gset r_
insert into identity.roles (account_id, role) values (:'m_id', 'moderator'), (:'ad_id', 'admin');
insert into groups.groups (name, visibility, join_policy)
values ('Porch', 'public', 'open') returning group_id as id \gset g_
insert into groups.memberships (group_id, actor_id, role) values
  (:'g_id', actors.actor_of(:'o_id'), 'organizer'),
  (:'g_id', actors.actor_of(:'a_id'), 'member');

select pg_temp.post(:'o_id', :'g_id') as id \gset op_
select pg_temp.post(:'a_id', :'g_id') as id \gset ap_
select pg_temp.post(:'ad_id', null) as id \gset adp_
select pg_temp.report(:'r_id', :'op_id') as done \gset
select pg_temp.report(:'r_id', :'ap_id') as done \gset
select pg_temp.report(:'r_id', :'adp_id') as done \gset
select pg_temp.case_of(:'op_id') as id \gset opc_
select pg_temp.case_of(:'ap_id') as id \gset apc_
select pg_temp.case_of(:'adp_id') as id \gset adpc_

select is(pg_temp.in_queue(:'o_id', 'group', :'g_id', :'opc_id'), 'false',
  'an organizer''s own reported post is not in their group queue');
select is(pg_temp.in_queue(:'o_id', 'group', :'g_id', :'apc_id'), 'true',
  'another member''s reported post in the same group is');
select is(pg_temp.in_queue(:'m_id', 'group', :'g_id', :'opc_id'), 'true',
  'a moderator still sees the organizer''s case in the group queue');
select is(pg_temp.in_queue(:'m_id', 'global', null, :'opc_id'), 'true',
  'and in the global queue');
select is(pg_temp.in_queue(:'ad_id', 'global', null, :'adpc_id'), 'false',
  'an admin''s own reported post is not in the admin''s global queue');
select is(pg_temp.in_queue(:'ad_id', 'global', null, :'apc_id'), 'true',
  'while another member''s case is');
select is(pg_temp.in_queue(:'m_id', 'global', null, :'adpc_id'), 'true',
  'and a moderator still sees the admin''s case');

select * from finish();
rollback;

-- #171: a queue leaves out open cases about the caller's own content (post,
-- comment or message), as get_case and act already refuse it, and paging over
-- such cases stays complete. Others still see those cases.
begin;
select plan(17);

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

-- Subjects other than posts. A comment is in its post's group scope; a message is
-- global, so the admin sees it. Reporting your own content is refused, so the
-- other side reports.
insert into content.comments (post_id, author_actor_id, account_id, text)
values (:'ap_id', actors.actor_of(:'o_id'), :'o_id', 'organizer comment') returning comment_id as id \gset oc_
insert into content.comments (post_id, author_actor_id, account_id, text)
values (:'ap_id', actors.actor_of(:'a_id'), :'a_id', 'member comment') returning comment_id as id \gset ac_
with c as (
  insert into messaging.conversations (kind, direct_pair)
  values ('direct', array[least(actors.actor_of(:'ad_id'), actors.actor_of(:'r_id')),
                          greatest(actors.actor_of(:'ad_id'), actors.actor_of(:'r_id'))])
  returning conversation_id)
insert into messaging.participants (conversation_id, actor_id)
select conversation_id, x from c cross join lateral
  unnest(array[actors.actor_of(:'ad_id'), actors.actor_of(:'r_id')]) x;
alter table messaging.messages disable trigger messages_broadcast;
insert into messaging.messages (conversation_id, sender_actor_id, text)
select conversation_id, actors.actor_of(:'ad_id'), 'admin message' from messaging.conversations where kind = 'direct';
insert into messaging.messages (conversation_id, sender_actor_id, text)
select conversation_id, actors.actor_of(:'r_id'), 'member message' from messaging.conversations where kind = 'direct';
alter table messaging.messages enable trigger messages_broadcast;
select message_id as id from messaging.messages where text = 'admin message' \gset adm_
select message_id as id from messaging.messages where text = 'member message' \gset rm_

create function pg_temp.report_as(account uuid, kind text, id uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select ''reported'' from (select api.report(%L, %L, ''spam'', null)) x', kind, id)) $$;
select pg_temp.report_as(:'r_id', 'comment', :'oc_id') as done \gset
select pg_temp.report_as(:'r_id', 'comment', :'ac_id') as done \gset
select pg_temp.report_as(:'r_id', 'message', :'adm_id') as done \gset
select pg_temp.report_as(:'ad_id', 'message', :'rm_id') as done \gset
select pg_temp.case_of(:'oc_id') as id \gset occ_
select pg_temp.case_of(:'ac_id') as id \gset acc_
select pg_temp.case_of(:'adm_id') as id \gset admc_
select pg_temp.case_of(:'rm_id') as id \gset rmc_

select isnt(:'occ_id'::text, null::text, 'fixture: the comment and message cases exist');
select is(pg_temp.in_queue(:'o_id', 'group', :'g_id', :'occ_id'), 'false',
  'an organizer''s own reported comment is not in their group queue');
select is(pg_temp.in_queue(:'o_id', 'group', :'g_id', :'acc_id'), 'true',
  'another member''s reported comment is');
select is(pg_temp.in_queue(:'m_id', 'group', :'g_id', :'occ_id'), 'true',
  'a moderator still sees the organizer''s comment case');
select is(pg_temp.in_queue(:'ad_id', 'global', null, :'admc_id'), 'false',
  'an admin''s own reported message is not in the global queue');
select is(pg_temp.in_queue(:'ad_id', 'global', null, :'rmc_id'), 'true',
  'another member''s reported message is');
select is(pg_temp.in_queue(:'m_id', 'global', null, :'admc_id'), 'true',
  'a moderator still sees the admin''s message case');

-- Paging over a group queue of 36 cases: the organizer's own posts are the 15th
-- and the 30th, so one sits mid-page and one ends the first page.
insert into groups.groups (name, visibility, join_policy)
values ('Field', 'public', 'open') returning group_id as id \gset f_
insert into groups.memberships (group_id, actor_id, role) values
  (:'f_id', actors.actor_of(:'o_id'), 'organizer'), (:'f_id', actors.actor_of(:'a_id'), 'member');
select pg_temp.post(:'o_id', :'f_id') as id \gset fp1_
select pg_temp.post(:'o_id', :'f_id') as id \gset fp2_
select pg_temp.report(:'r_id', :'fp1_id') as done \gset
select pg_temp.report(:'r_id', :'fp2_id') as done \gset
insert into moderation.cases (subject_type, subject_id, scope_kind, scope_id, opened_at)
select 'post', gen_random_uuid(), 'group', :'f_id', '2026-12-01Z'::timestamptz + n * interval '1 minute'
from generate_series(1, 34) n;
-- Slots 15 and 30 of 36 hold the own cases, in a minute no other case uses.
update moderation.cases set opened_at = '2026-12-01 00:14:30Z' where subject_id = :'fp1_id';
update moderation.cases set opened_at = '2026-12-01 00:29:30Z' where subject_id = :'fp2_id';

create function pg_temp.walk(account uuid, grp uuid) returns jsonb language plpgsql as $$
declare cur text; pages jsonb := '[]'; page jsonb;
begin
  perform tests.set_member(account);
  loop
    select coalesce(jsonb_agg(case_id order by opened_at), '[]'), max(next_cursor) into page, cur
    from api.list_queue('group', grp, cur);
    pages := pages || jsonb_build_array(page);
    exit when cur is null;
  end loop;
  perform tests.reset_role();
  return pages;
exception when others then perform tests.reset_role(); raise;
end $$;
create temp table walked as select pg_temp.walk(:'o_id', :'f_id') as pages;
create temp table walked_mod as select pg_temp.walk(:'m_id', :'f_id') as pages;

select is((select array[jsonb_array_length(pages -> 0), jsonb_array_length(pages -> 1),
                        jsonb_array_length(pages)] from walked),
  array[30, 4, 2], 'the organizer''s walk is a full page of 30, then 4 (own cases left out)');
select is((select (pages -> 0) || (pages -> 1) from walked),
  (select jsonb_agg(case_id order by opened_at) from moderation.cases
   where scope_id = :'f_id' and subject_id not in (:'fp1_id', :'fp2_id')),
  'every other case appears once, in order, and neither own case does');
select is((select (pages -> 0) || (pages -> 1) from walked_mod),
  (select jsonb_agg(case_id order by opened_at) from moderation.cases where scope_id = :'f_id'),
  'a moderator''s walk holds all 36 cases, own ones included');

select * from finish();
rollback;

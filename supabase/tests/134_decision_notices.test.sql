-- 0103: a member hears of a warning, of a post or comment of theirs that was hidden, and of
-- the answer to a request to join a group. No notice names who decided, or holds text.
begin;
select plan(43);

-- As the member, or as the server when `account` is null.
create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  if account is null then perform tests.set_service(); else perform tests.set_member(account); end if;
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;
-- Deliver the newest event of a kind as the server: rows created, or the error.
create function pg_temp.deliver(kind text) returns text language sql as $$
  select pg_temp.as_account(null, format('select api.deliver_notifications(%s)::text',
    (select max(id) from kernel.domain_events where event_type = kind))) $$;
create function pg_temp.act(moderator uuid, type text, id uuid, action text) returns text
language sql as $$
  select case when pg_temp.as_account(moderator, format(
    'select api.act(%L, %L, ''A note for the log'', %L)::text',
    jsonb_build_object('subject_type', type, 'subject_id', id), action,
    case when action = 'suspend' then now() + interval '1 day' end)) ~ '^\d+$' then 'ok' else 'no' end $$;
-- The member's inbox, newest first: type:subject type:params.
create function pg_temp.inbox(account uuid) returns text[] language sql as $$
  select string_to_array(pg_temp.as_account(account,
    'select string_agg(type || '':'' || subject_type || '':'' || params::text, ''|'')
     from api.list_notifications()'), '|') $$;
create function pg_temp.post(account uuid, body text) returns uuid language sql as $$
  select pg_temp.as_account(account, format('select post_id::text from api.create_post(
    acting_as => %L, content_language => ''en'', text => %L)', actors.actor_of(account), body))::uuid $$;
create function pg_temp.join(account uuid, grp uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select api.join(%L)', grp)) $$;
create function pg_temp.answer(organizer uuid, account uuid, grp uuid, yes boolean) returns text
language sql as $$
  select pg_temp.as_account(organizer, format(
    'select ''ok'' from (select api.decide_join_request(%L, %L)) x',
    (select r.request_id from groups.join_requests r where r.group_id = grp
       and r.actor_id = actors.actor_of(account) and r.state = 'pending'), yes)) $$;

select tests.make_member() as a_id, tests.make_member() as b_id, tests.make_member() as c_id,
  tests.make_member() as d_id, tests.make_member() as e_id, tests.make_member() as o_id, tests.make_member() as mod_id \gset
insert into identity.roles (account_id, role) values (:'mod_id', 'moderator');
select actors.actor_of(:'a_id') as aa_id, actors.actor_of(:'b_id') as ba_id,
  actors.actor_of(:'o_id') as oa_id, actors.actor_of(:'mod_id') as ma_id \gset

-- A warning ------------------------------------------------------------------------------------

select pg_temp.post(:'a_id', 'One of mine') as id \gset p1_
select is(pg_temp.act(:'mod_id', 'post', :'p1_id', 'warn'), 'ok', 'a moderator warns the author of a post');
select is(pg_temp.deliver('sanction.created'), '1', 'the author gets one notice');
select is(pg_temp.inbox(:'a_id'), array['warning:sanction:{}'], 'that says there is a warning and no more');
select is(pg_temp.deliver('sanction.created'), '0', 'and gets it once');
select is(
  (select row(n.actor_id, n.subject_id = (select s.sanction_id from moderation.sanctions s
                                          where s.account_id = :'a_id'))::text
   from notifications.notifications n where n.recipient_account_id = :'a_id'),
  '(,t)', 'it names nobody, and points to the sanction');
select is(pg_temp.act(:'mod_id', 'profile', :'aa_id', 'warn') || pg_temp.deliver('sanction.created'),
  'ok1', 'a second warning, about a profile, is another notice');
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'ba_id', :'ma_id');
select is(pg_temp.act(:'mod_id', 'profile', :'ba_id', 'warn') || pg_temp.deliver('sanction.created'),
  'ok1', 'a member who blocks the moderator still hears of it');
select is(pg_temp.act(:'mod_id', 'profile', :'ba_id', 'warn'), 'ok', 'a warning delivered late');
update kernel.domain_events set created_at = now() - interval '20 days' where event_type = 'sanction.created';
select is(pg_temp.deliver('sanction.created'), '1', 'is still a notice');
select is(pg_temp.act(:'mod_id', 'profile', :'ba_id', 'suspend') || pg_temp.deliver('sanction.created'),
  'ok0', 'a suspension makes none');

-- Hidden --------------------------------------------------------------------------------------

select pg_temp.post(:'c_id', 'Words nobody else should read') as id \gset p2_
select is(pg_temp.act(:'mod_id', 'post', :'p2_id', 'hide') || pg_temp.deliver('content.hidden'),
  'ok1', 'the author of a hidden post gets a notice');
select is(pg_temp.inbox(:'c_id'), array['content_hidden:post:{}'], 'that says it was a post');
select is(
  (select row(n.actor_id, n.subject_id = :'p2_id')::text from notifications.notifications n
   where n.recipient_account_id = :'c_id'), '(,t)', 'it names nobody, and points to the post');
select pg_temp.as_account(:'c_id', format('select comment_id::text from api.add_comment(
  post => %L, text => ''Nice'', acting_as => actors.actor_of(%L))', :'p1_id', :'c_id')) as id \gset cm_
select is(pg_temp.act(:'mod_id', 'comment', :'cm_id', 'hide') || pg_temp.deliver('content.hidden'),
  'ok1', 'so does the author of a hidden comment');
select is((pg_temp.inbox(:'c_id'))[1], 'content_hidden:comment:{}', 'that says it was a comment');

select pg_temp.post(:'c_id', 'Three') as id \gset p3_
select is(pg_temp.act(:'mod_id', 'post', :'p3_id', 'hide') || pg_temp.act(:'mod_id', 'post', :'p3_id', 'restore')
  || pg_temp.deliver('content.hidden'), 'okok0', 'a post restored before the notice makes none');
select is(pg_temp.act(:'mod_id', 'post', :'p3_id', 'hide'), 'ok', 'hidden again');
update kernel.domain_events set created_at = now() - interval '20 days' where event_type = 'content.hidden';
select is(pg_temp.deliver('content.hidden'), '1', 'and delivered late, it is still a notice');
select pg_temp.post(:'c_id', 'Four') as id \gset p4_
select pg_temp.act(:'mod_id', 'post', :'p4_id', 'hide') as x \gset ignored_
select pg_temp.as_account(:'c_id', format('select api.delete_post(%L)::text', :'p4_id')) as x \gset ignored_
select is(pg_temp.deliver('content.hidden'), '0', 'a post its author has deleted makes none');
select pg_temp.as_account(:'c_id', format('select comment_id::text from api.add_comment(
  post => %L, text => ''Nice too'', acting_as => actors.actor_of(%L))', :'p1_id', :'c_id')) as id \gset cm2_
select pg_temp.act(:'mod_id', 'comment', :'cm2_id', 'hide') as x \gset ignored_
select pg_temp.as_account(:'c_id', format('select api.delete_comment(%L)::text', :'cm2_id')) as x \gset ignored_
select is(
  (select state from content.comments where comment_id = :'cm2_id')
    || (select payload ->> 'subject_id' = :'cm2_id' from kernel.domain_events
        where event_type = 'content.hidden' order by id desc limit 1)::text
    || pg_temp.deliver('content.hidden'), 'deletedtrue0', 'nor does a comment its author has deleted');
select is(pg_temp.act(:'mod_id', 'profile', actors.actor_of(:'c_id'), 'hide') || pg_temp.deliver('content.hidden'),
  'ok0', 'nor does a hidden profile');
-- Hidden by screening, whose event has no action.
select pg_temp.post(:'d_id', 'Five') as id \gset p5_
insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'p5_id');
select kernel.emit('content.hidden', jsonb_build_object('subject_type', 'post', 'subject_id', :'p5_id',
  'reason', 'screening', 'recipients',
  jsonb_build_array(jsonb_build_object('account', :'d_id', 'role', 'author')))) as x \gset ignored_
select is(pg_temp.deliver('content.hidden'), '1', 'one hidden by screening does');

-- The answer to a join request ----------------------------------------------------------------------

insert into groups.groups (name, visibility, join_policy)
values ('Porch Talk', 'private', 'approval') returning group_id as id \gset g_
insert into groups.memberships (group_id, actor_id, role) values (:'g_id', :'oa_id', 'owner');
select is(pg_temp.join(:'c_id', :'g_id') || pg_temp.answer(:'o_id', :'c_id', :'g_id', true)
  || pg_temp.deliver('group.join_decided'), 'requestedok1', 'an approved request tells who asked');
select is((pg_temp.inbox(:'c_id'))[1],
  'join_answer:group:' || jsonb_build_object('group_id', :'g_id'::uuid, 'result', 'approved')::text,
  'with the group and the answer');
select is((select count(*)::integer from notifications.notifications n
           where n.type = 'join_answer' and n.actor_id is not null), 0, 'and names no organizer');
select is(pg_temp.inbox(:'o_id'), '{}'::text[], 'nobody else is told');

select is(pg_temp.join(:'d_id', :'g_id') || pg_temp.answer(:'o_id', :'d_id', :'g_id', false)
  || pg_temp.deliver('group.join_decided'), 'requestedok1', 'a declined request tells who asked');
select is((pg_temp.inbox(:'d_id'))[1],
  'join_answer:group:' || jsonb_build_object('group_id', :'g_id'::uuid, 'result', 'declined')::text,
  'with the answer');
-- Asked by a member with no notice about the group yet, for this one to fold into.
select is(pg_temp.join(:'e_id', :'g_id') || pg_temp.answer(:'o_id', :'e_id', :'g_id', false)
  || pg_temp.join(:'e_id', :'g_id') || pg_temp.deliver('group.join_decided'), 'requestedokrequested0',
  'an answer from before they asked again makes none');
select is(pg_temp.join(:'d_id', :'g_id') || pg_temp.answer(:'o_id', :'d_id', :'g_id', true), 'requestedok',
  'a member who was declined asks again and is approved');
update kernel.domain_events set created_at = now() - interval '20 days' where event_type = 'group.join_decided';
select pg_temp.deliver('group.join_decided') as x \gset ignored_
select is(pg_temp.inbox(:'d_id'), array[
  'join_answer:group:' || jsonb_build_object('group_id', :'g_id'::uuid, 'result', 'approved')::text,
  'content_hidden:post:{}'], 'and delivered late, it takes the place of the unseen first answer');
select is(pg_temp.join(:'a_id', :'g_id') || pg_temp.answer(:'o_id', :'a_id', :'g_id', true), 'requestedok',
  'a third member is let in');
select pg_temp.as_account(:'a_id', format('select api.leave(%L)::text', :'g_id')) as x \gset ignored_
select is(pg_temp.deliver('group.join_decided'), '0', 'and has left before the notice: none');
select is(pg_temp.join(:'a_id', :'g_id') || pg_temp.answer(:'o_id', :'a_id', :'g_id', true), 'requestedok',
  'asks again and is let in');
update groups.groups set state = 'deleted' where group_id = :'g_id';
select is(pg_temp.deliver('group.join_decided'), '0', 'but the group is gone: none');
update groups.groups set state = 'active' where group_id = :'g_id';

-- Switches ----------------------------------------------------------------------------------------------

select is(pg_temp.as_account(:'a_id', 'select string_agg(type, '','' order by type) from api.get_preferences()
    where type in (''warning'', ''content_hidden'', ''join_answer'')'), 'join_answer',
  'only the join answer has a switch');
select is(
  array[pg_temp.as_account(:'a_id', 'select api.set_preference(''warning'', false)::text'),
        pg_temp.as_account(:'a_id', 'select api.set_preference(''content_hidden'', false)::text')],
  array['kv:invalid', 'kv:invalid'], 'the others can''t be turned off');
select is(pg_temp.as_account(:'a_id', 'select api.set_preference(''join_answer'', false)::text'), '',
  'the join answer can');
select is(pg_temp.deliver('group.join_decided'), '0', 'and then makes no notice');

-- Push ------------------------------------------------------------------------------------------------------

select pg_temp.as_account(:'c_id', 'select api.register_push_token(''ExponentPushToken[ccc]'', ''android'')::text') as x \gset ignored_
select pg_temp.post(:'c_id', 'Six') as id \gset p6_
select is(pg_temp.act(:'mod_id', 'post', :'p6_id', 'hide') || pg_temp.deliver('content.hidden')
  || pg_temp.act(:'mod_id', 'post', :'p6_id', 'warn') || pg_temp.deliver('sanction.created'), 'ok1ok1',
  'a member with a phone is told of both');
create temp table pushed as
  select p.* from notifications.push_claim() p;
select is((select string_agg(type, ',' order by type) from pushed), 'content_hidden,warning', 'and both are pushed');
select is((select count(*)::integer from pushed where params <> '{}' or data ? 'actor_id'), 0,
  'with no name and no text');
select ok((select bool_and(p::text !~* 'note for the log|six|nobody else') from pushed p)
  and not exists (select from notifications.notifications n where n::text ~* 'note for the log|six|nobody else'),
  'nor is there any in the inbox rows');

select * from finish();
rollback;

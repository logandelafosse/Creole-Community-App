-- #172: the conversation list counts unread messages from the read position on
-- and returns the same rows, order, unread counts and cursors as the list that
-- counted every message (ref_list below is 0039's body, with 0130's rows for a
-- group chat that has no message the viewer can see). The fixture makes the
-- newest message invisible to the viewer in several ways and gives the viewer
-- read positions of every kind.
begin;
select plan(10);

create function pg_temp.ref_list(account uuid, cursor_at timestamptz, cursor_id uuid)
returns table (
  conversation_id uuid, kind text, other_actor_id uuid, other_name text,
  other_avatar_media_id uuid, last_message_id uuid, last_sender_actor_id uuid,
  last_text text, last_at timestamptz, unread_count integer, title text, closed boolean
)
language plpgsql stable set search_path = '' as $$
#variable_conflict use_column
declare
  me uuid := graph.me(ref_list.account);
begin
  return query
  select c.conversation_id, c.kind, o.actor_id,
    case when not moderation.is_hidden('profile', o.actor_id) then mp.display_name end,
    case when not moderation.is_hidden('profile', o.actor_id) then mp.avatar_media_id end,
    l.message_id, l.sender_actor_id, l.text, coalesce(l.created_at, mine.joined_at),
    (select count(*)::integer from messaging.messages u
     left join messaging.messages r on r.message_id = rc.last_read_message_id
     where u.conversation_id = c.conversation_id and u.sender_actor_id <> me
       and messaging.visible_to(me, u)
       and (r.message_id is null or (u.created_at, u.message_id) > (r.created_at, r.message_id))),
    c.title, c.state = 'closed'
  from messaging.participants mine
  join messaging.conversations c on c.conversation_id = mine.conversation_id
  left join lateral (
    select p.actor_id from messaging.participants p
    join actors.actors oa on oa.actor_id = p.actor_id and oa.status = 'active'
    where c.kind = 'direct' and p.conversation_id = c.conversation_id and p.actor_id <> me) o
    on true
  left join actors.member_profiles mp on mp.actor_id = o.actor_id
  left join lateral (
    select m.* from messaging.messages m
    where m.conversation_id = c.conversation_id and messaging.visible_to(me, m)
    order by m.created_at desc, m.message_id desc limit 1) l
    on true
  left join messaging.read_cursors rc
    on rc.conversation_id = c.conversation_id and rc.actor_id = me
  where mine.actor_id = me and mine.left_at is null
    and (c.kind = 'group_chat' or (o.actor_id is not null and l.message_id is not null))
    and (ref_list.cursor_at is null
         or (coalesce(l.created_at, mine.joined_at), coalesce(l.message_id, c.conversation_id))
            < (ref_list.cursor_at, ref_list.cursor_id))
  order by coalesce(l.created_at, mine.joined_at) desc, coalesce(l.message_id, c.conversation_id) desc
  limit 20;
end $$;

-- The viewer and 30 members; conversation i is with member i, three messages
-- each, the newest at minute i.
select tests.make_member() as id \gset v_
select actors.actor_of(:'v_id') as id \gset va_
create temp table m as
select i, tests.make_member() as account_id, null::uuid as actor_id, null::uuid as conv
from generate_series(1, 30) i;
update m set actor_id = actors.actor_of(account_id);
with made as (
  insert into messaging.conversations (kind, direct_pair)
  select 'direct', array[least(:'va_id'::uuid, actor_id), greatest(:'va_id'::uuid, actor_id)] from m
  returning conversation_id, direct_pair)
update m set conv = made.conversation_id from made where actor_id = any(made.direct_pair);
insert into messaging.participants (conversation_id, actor_id, joined_at)
select conv, a, '2026-11-01Z' from m cross join lateral unnest(array[actor_id, :'va_id'::uuid]) a;

alter table messaging.messages disable trigger messages_broadcast;
insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
select m.conv, case when n = 2 then :'va_id'::uuid else m.actor_id end, 'message ' || n,
       '2026-12-01Z'::timestamptz + (m.i * 60 - (3 - n) * 10) * interval '1 second'
from m cross join generate_series(1, 3) n;
alter table messaging.messages enable trigger messages_broadcast;

-- Newest message invisible to the viewer: held (28), hidden (25, 26). Member 27's
-- profile hidden: only the viewer's own message shows. Member 24 inactive: no row.
-- 23 has no message at all, 22 was left, 29 holds every message.
update messaging.messages set state = 'held'
where conversation_id = (select conv from m where i = 28) and text = 'message 3';
insert into moderation.hidden_subjects (subject_type, subject_id)
select 'message', message_id from messaging.messages
where text = 'message 3' and conversation_id in (select conv from m where i in (25, 26));
insert into moderation.hidden_subjects (subject_type, subject_id)
select 'profile', actor_id from m where i = 27;
update actors.actors set status = 'inactive' where actor_id = (select actor_id from m where i = 24);
delete from messaging.messages where conversation_id = (select conv from m where i = 23);
update messaging.participants set left_at = now()
where actor_id = :'va_id' and conversation_id = (select conv from m where i = 22);
update messaging.messages set state = 'held'
where conversation_id = (select conv from m where i = 29) and sender_actor_id <> :'va_id';
delete from messaging.messages
where conversation_id = (select conv from m where i = 29) and sender_actor_id = :'va_id';
-- Two conversations whose newest messages share a timestamp.
update messaging.messages set created_at = '2026-12-01 05:00Z'
where text = 'message 3' and conversation_id in (select conv from m where i in (18, 19));
-- A group chat of the viewer and two members. Read positions: the oldest message
-- (1, 2, 9), the newest (13), the viewer's own (14), a held one (28), none for the rest.
with g as (
  insert into messaging.conversations (kind, title) values ('group_chat', 'Porch') returning conversation_id)
insert into messaging.participants (conversation_id, actor_id, joined_at)
select conversation_id, a, '2026-11-01Z' from g cross join lateral
  unnest(array[:'va_id'::uuid, (select actor_id from m where i = 1), (select actor_id from m where i = 2)]) a;
insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
select conversation_id, (select actor_id from m where i = 2), 'group message', '2026-12-01 03:00Z'
from messaging.conversations where title = 'Porch';
insert into messaging.read_cursors (conversation_id, actor_id, last_read_message_id)
select mm.conversation_id, :'va_id', mm.message_id
from messaging.messages mm join m on m.conv = mm.conversation_id
where (m.i in (1, 2, 9) and mm.text = 'message 1') or (m.i = 13 and mm.text = 'message 3')
   or (m.i = 14 and mm.text = 'message 2') or (m.i = 28 and mm.text = 'message 3');

-- A hidden message as read position: member 10's first message (conversation 10).
insert into moderation.hidden_subjects (subject_type, subject_id)
select 'message', message_id from messaging.messages
where text = 'message 1' and conversation_id = (select conv from m where i = 10);
insert into messaging.read_cursors (conversation_id, actor_id, last_read_message_id)
select conversation_id, :'va_id', message_id from messaging.messages
where text = 'message 1' and conversation_id = (select conv from m where i = 10);
-- Tied timestamps inside one conversation: 5 reads up to the lower id of its pair,
-- 6 up to the higher id.
insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
select m.conv, m.actor_id, 'tie ' || n, case when m.i = 5 then '2026-12-01 06:00Z'::timestamptz
                                               else '2026-12-01 06:10Z'::timestamptz end
from m cross join generate_series(1, 2) n where m.i in (5, 6);
insert into messaging.read_cursors (conversation_id, actor_id, last_read_message_id)
select mm.conversation_id, :'va_id', (array_agg(mm.message_id order by mm.message_id))[case when m.i = 5 then 1 else 2 end]
from messaging.messages mm join m on m.conv = mm.conversation_id
where m.i in (5, 6) and mm.text like 'tie %' group by mm.conversation_id, m.i;
-- The viewer blocks member 2: in Porch, an earlier message from member 1 is the
-- newest the viewer can see.
insert into graph.blocks (blocker_actor_id, blocked_actor_id)
values (:'va_id', (select actor_id from m where i = 2));
insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
select conversation_id, (select actor_id from m where i = 1), 'earlier message', '2026-12-01 02:00Z'
from messaging.conversations where title = 'Porch';
-- Late joiner: the viewer joined 'Late' at 02:30 and has read up to a message sent
-- before that. 'Early' has only messages from before the join: it is listed with no last message.
with g as (
  insert into messaging.conversations (kind, title) values ('group_chat', 'Late'), ('group_chat', 'Early')
  returning conversation_id, title)
insert into messaging.participants (conversation_id, actor_id, joined_at)
select g.conversation_id, a.actor, case when a.actor = :'va_id'::uuid then '2026-12-01 02:30Z'::timestamptz
                                         else '2026-11-01Z' end
from g cross join lateral unnest(array[:'va_id'::uuid, (select actor_id from m where i = 3)]) a(actor);
insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
select c.conversation_id, (select actor_id from m where i = 3), x.text, x.at
from messaging.conversations c
join (values ('Late', 'before 1', '2026-12-01 01:50Z'::timestamptz), ('Late', 'before 2', '2026-12-01 02:10Z'),
             ('Late', 'after', '2026-12-01 02:50Z'), ('Early', 'before 3', '2026-12-01 02:20Z')) x(title, text, at)
  on x.title = c.title;
insert into messaging.read_cursors (conversation_id, actor_id, last_read_message_id)
select conversation_id, :'va_id', message_id from messaging.messages where text = 'before 1';

create function pg_temp.page(src text, account uuid, cursor_at timestamptz, cursor_id uuid)
returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]'') from %s($1, $2, $3) x', src)
    into r using account, cursor_at, cursor_id;
  return r;
end $$;

create temp table ref1 as select pg_temp.page('pg_temp.ref_list', :'v_id', null, null) as j;
create temp table new1 as select pg_temp.page('messaging.list_conversations', :'v_id', null, null) as j;
select is((select j from new1), (select j from ref1), 'first page: the same rows in the same order');
select cmp_ok(jsonb_array_length((select j from ref1)), '=', 20, 'fixture: the first page is full');
select cmp_ok(
  (select count(distinct r ->> 'unread_count') from jsonb_array_elements((select j from ref1)) r),
  '>=', 3::bigint, 'fixture: the unread counts differ');

select (j -> 19 ->> 'last_at')::timestamptz as at20, (j -> 19 ->> 'last_message_id')::uuid as id20,
       (j -> 6 ->> 'last_at')::timestamptz as at7, (j -> 6 ->> 'last_message_id')::uuid as id7
from ref1 \gset
select is(pg_temp.page('messaging.list_conversations', :'v_id', :'at20', :'id20'),
  pg_temp.page('pg_temp.ref_list', :'v_id', :'at20', :'id20'), 'second page from the first page''s cursor');
select cmp_ok(jsonb_array_length(pg_temp.page('pg_temp.ref_list', :'v_id', :'at20', :'id20')), '>', 0,
  'fixture: there is a second page');
select is(pg_temp.page('messaging.list_conversations', :'v_id', :'at7', :'id7'),
  pg_temp.page('pg_temp.ref_list', :'v_id', :'at7', :'id7'), 'a cursor in the middle of a page');

-- Fixture: each edge case shows in the row it is meant to change.
create function pg_temp.row_of(j jsonb, conv uuid) returns jsonb language sql as $$
  select r from jsonb_array_elements(j) r where (r ->> 'conversation_id')::uuid = conv $$;
select is(
  (select array[r ->> 'last_text', r ->> 'unread_count'] from (select pg_temp.row_of(j, (select conversation_id from messaging.conversations where title = 'Porch')) r from ref1) x),
  array['earlier message', '1'], 'fixture: a blocked member''s messages leave a group chat''s last message and count');
select is(
  (select array[r ->> 'last_text', r ->> 'unread_count'] from (select pg_temp.row_of(j, (select conversation_id from messaging.conversations where title = 'Late')) r from ref1) x),
  array['after', '1'], 'fixture: a late joiner counts only what they can see after the read position');
select is(
  (select array[r ->> 'last_text', r ->> 'unread_count', ((r ->> 'last_at')::timestamptz = '2026-12-01 02:30Z')::text]
   from (select pg_temp.row_of(j, (select conversation_id from messaging.conversations where title = 'Early')) r from ref1) x),
  array[null, '0', 'true'], 'fixture: a group chat with only pre-join messages shows none, at the time of joining');

select is(
  (select array[pg_temp.row_of(j, (select conv from m where i = 5)) ->> 'unread_count',
                pg_temp.row_of(j, (select conv from m where i = 6)) ->> 'unread_count',
                pg_temp.row_of(j, (select conv from m where i = 10)) ->> 'unread_count'] from (select (select j from ref1) || pg_temp.page('pg_temp.ref_list', :'v_id', :'at20', :'id20') as j) x),
  array['1', '0', '1'], 'fixture: tied timestamps and a hidden read position count as expected');

select * from finish();
rollback;

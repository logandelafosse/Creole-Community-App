-- Who is in a group chat: its people can list each other (a hidden profile
-- masked, a block either way or an inactive member left out, a mute not);
-- only the member who made it can add people, and never someone who left; a
-- chat is in its people's lists from the moment they are in it, and pages
-- carry on across chats with and without messages.
begin;
select plan(40);

-- As the member; the error text on failure.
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

-- The people a member sees in a chat: names in order, '-' for no name, the caller marked.
create function pg_temp.people(account uuid, conv uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    $q$select coalesce(string_agg(coalesce(name, '-') || case when me then ' (me)' else '' end, ', '
         order by n), '') from api.group_chat_people(%L) with ordinality p(actor_id, name, photo, me, n)$q$,
    conv))
$$;
create function pg_temp.add(account uuid, conv uuid, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.add_to_group_chat(%L, %L)::text', conv, actor))
$$;
create function pg_temp.leave(account uuid, conv uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.leave_conversation(%L)::text', conv))
$$;
-- The titles in a member's list, in order.
create function pg_temp.titles(account uuid) returns text
language sql as $$
  select pg_temp.as_account(account,
    $q$select coalesce(string_agg(title, ', ' order by n), '')
       from api.list_conversations() with ordinality l(conversation_id, kind, other_actor_id,
         other_name, other_avatar, last_message_id, last_sender, last_text, last_at, unread, title,
         closed, n) where kind = 'group_chat'$q$)
$$;

select tests.make_member() as a_id, tests.make_member() as b_id, tests.make_member() as c_id,
  tests.make_member() as d_id, tests.make_member() as x_id \gset
select actors.actor_of(:'a_id') as aa, actors.actor_of(:'b_id') as ba,
  actors.actor_of(:'c_id') as ca, actors.actor_of(:'d_id') as da, actors.actor_of(:'x_id') as xa \gset
update actors.member_profiles p set display_name = v.name
from (values (:'aa'::uuid, 'Ada'), (:'ba'::uuid, 'Ben'), (:'ca'::uuid, 'Cora'), (:'da'::uuid, 'Dee'))
  v(actor_id, name) where p.actor_id = v.actor_id;

select pg_temp.as_account(:'a_id', format('select api.create_group_chat(%L::uuid[], ''Porch'')::text',
  array[:'ba', :'ca'])) as g \gset

-- Listed from creation -----------------------------------------------------------------

select is(pg_temp.titles(:'a_id'), 'Porch', 'a new chat is in its maker''s list before any message');
select is(pg_temp.titles(:'b_id'), 'Porch', 'and in the list of someone added to it');
select is(pg_temp.titles(:'x_id'), '', 'and in nobody else''s');
select is(pg_temp.as_account(:'b_id', $$select format('%s/%s/%s/%s', last_message_id is null,
    last_text is null, unread_count, last_at is not null) from api.list_conversations()$$), 't/t/0/t',
  'with no last message, nothing unread, and a time');

-- Who is in it ---------------------------------------------------------------------------

select is(pg_temp.people(:'a_id', :'g'), 'Ada (me), Ben, Cora', 'the maker sees everyone in it');
select is(pg_temp.people(:'b_id', :'g'), 'Ada, Ben (me), Cora', 'and so does each other person');
select is(pg_temp.people(:'x_id', :'g'), 'kv:not_found', 'someone outside the chat doesn''t');
select is(pg_temp.people(:'a_id', gen_random_uuid()), 'kv:not_found', 'an unknown chat reads the same');
select pg_temp.as_account(:'a_id', format('select api.open_direct(%L)::text', :'ba')) as dm \gset
select is(pg_temp.people(:'a_id', :'dm'), 'kv:invalid', 'a direct conversation has no list of people');
select is(pg_temp.people(:'x_id', :'dm'), 'kv:not_found',
  'and says nothing to someone who isn''t in it');
select tests.set_anon();
select throws_ok(format('select * from api.group_chat_people(%L)', :'g'), '42501', null,
  'a caller with no account can''t ask');
select tests.reset_role();

insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'ca');
select is(pg_temp.people(:'a_id', :'g'), 'Ada (me), Ben, -',
  'a hidden profile keeps its row, last, without a name');
select is(pg_temp.people(:'c_id', :'g'), 'Ada, Ben, Cora (me)', 'its owner still sees their own name');
delete from moderation.hidden_subjects where subject_id = :'ca';

select pg_temp.as_account(:'a_id', format('select api.mute(%L)::text', :'ba')) as _ \gset
select is(pg_temp.people(:'a_id', :'g'), 'Ada (me), Ben, Cora', 'someone I muted is still listed');
select pg_temp.as_account(:'b_id', format('select api.block(%L)::text', :'ca')) as _ \gset
select is(pg_temp.people(:'b_id', :'g'), 'Ada, Ben (me)', 'someone I blocked is not');
select is(pg_temp.people(:'c_id', :'g'), 'Ada, Cora (me)', 'nor is someone who blocked me');
select is(pg_temp.people(:'a_id', :'g'), 'Ada (me), Ben, Cora', 'others still see both');
select pg_temp.as_account(:'b_id', format('select api.unblock(%L)::text', :'ca')) as _ \gset

update actors.actors set status = 'inactive' where actor_id = :'ca';
select is(pg_temp.people(:'a_id', :'g'), 'Ada (me), Ben', 'an inactive member is left out');
update actors.actors set status = 'active' where actor_id = :'ca';

-- Adding ---------------------------------------------------------------------------------

select is((select array_agg(actor_id) from messaging.participants
           where conversation_id = :'g' and creator), array[:'aa']::uuid[], 'the chat notes who made it');
select is((select count(*)::int from messaging.participants
           where conversation_id = :'dm' and creator), 0, 'a direct conversation has no maker');
select is(pg_temp.add(:'b_id', :'g', :'da'), 'kv:forbidden', 'someone who didn''t make it can''t add');
select is(pg_temp.add(:'b_id', :'g', :'ca'), 'kv:forbidden', 'not even a person already in it');
select is(pg_temp.add(:'x_id', :'g', :'da'), 'kv:not_found', 'nor can someone outside it');
select is((select count(*)::int from kernel.domain_events
           where event_type = 'conversation.participant_added'), 0, 'a refused add emits nothing');
select is(pg_temp.add(:'a_id', :'g', :'da'), '', 'the maker can');
select is(pg_temp.people(:'b_id', :'g'), 'Ada, Ben (me), Cora, Dee', 'and everyone sees who came');
select is(pg_temp.titles(:'d_id'), 'Porch', 'the chat is in the new person''s list at once');

select is(pg_temp.leave(:'c_id', :'g'), '', 'someone leaves');
select is(pg_temp.people(:'a_id', :'g'), 'Ada (me), Ben, Dee', 'and is no longer listed');
select is(pg_temp.people(:'c_id', :'g'), 'kv:not_found', 'or able to see who is in it');
select is(pg_temp.titles(:'c_id'), '', 'and the chat leaves their list');
select is(pg_temp.add(:'a_id', :'g', :'ca'), 'kv:not_accepting_messages',
  'the maker can''t put them back');
select is((select left_at is not null from messaging.participants
           where conversation_id = :'g' and actor_id = :'ca'), true, 'they stay out');

select is(pg_temp.leave(:'a_id', :'g'), '', 'the maker leaves');
select is(pg_temp.add(:'a_id', :'g', :'xa'), 'kv:not_found', 'then the maker can''t add');
select is(pg_temp.add(:'b_id', :'g', :'xa'), 'kv:forbidden', 'and neither can the people still in it');
select is(pg_temp.people(:'d_id', :'g'), 'Ben, Dee (me)', 'who still see each other');

-- Paging --------------------------------------------------------------------------------
-- 45 chats of x: every third has a message, the rest are empty; some share a
-- time with a neighbour of the other kind.
create temp table chats as
select gen_random_uuid() as id, i, '2026-12-01Z'::timestamptz + (i / 2) * interval '1 minute' as at
from generate_series(1, 45) i;
insert into messaging.conversations (conversation_id, kind, title)
select id, 'group_chat', 'Chat ' || i from chats;
insert into messaging.participants (conversation_id, actor_id, joined_at)
select id, a, case when i % 3 = 0 then at - interval '1 day' else at end
from chats cross join unnest(array[:'xa', :'ba']::uuid[]) a;
insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
select id, :'ba', 'hi', at from chats where i % 3 = 0;

create temp table seen (page int, n bigint, id uuid);
do $$
declare
  account uuid := (select a.account_id from actors.actors a
    join messaging.participants p on p.actor_id = a.actor_id
    join chats c on c.id = p.conversation_id
    where not exists (select from messaging.messages m where m.sender_actor_id = a.actor_id) limit 1);
  at timestamptz;
  id uuid;
  n int;
begin
  for page in 1..4 loop
    insert into seen select page, l.n, l.conversation_id
    from messaging.list_conversations(account, at, id) with ordinality l(conversation_id, kind, o, on_,
      oa, last_message_id, ls, lt, last_at, u, title, closed, n);
    select l.last_at, coalesce(l.last_message_id, l.conversation_id) into at, id
    from messaging.list_conversations(account, at, id) l order by l.last_at,
      coalesce(l.last_message_id, l.conversation_id) limit 1;
  end loop;
end $$;
select is((select array_agg(c order by page) from (select page, count(*)::int c from seen group by page) x),
  array[20, 20, 5], 'pages carry on across chats with and without messages');
select is((select count(distinct id)::int from seen), 45, 'each chat once');

select is_empty($$select * from tests.invariant_violations() where object ~ '(group_chat|conversations)'$$,
  'the calls keep the structural invariants');

select * from finish();
rollback;

-- K68: group chats. Creating one above messaging.group_chat_max is refused
-- with the limit in the error; adding someone applies the direct-message
-- rules between the adder and the added member (a block either way, their
-- policy); only current participants read, write or add; messages between
-- participants with a block either way are hidden from each other, in lists
-- and in the inbox broadcast; a member added later sees messages from when
-- they joined; leaving down to one participant closes the chat, and a closed
-- chat takes no messages and no new members; a member who left can be added
-- again and then sees only their own old messages and new ones.
begin;
select plan(76);

select to_regclass('realtime.messages') is not null as has_rt \gset

-- As the member; the error text (and its detail, if any) on failure.
create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
  detail text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  get stacked diagnostics detail = pg_exception_detail;
  perform tests.reset_role();
  return sqlerrm || coalesce(nullif(' / ' || detail, ' / '), '');
end $$;

create function pg_temp.create(account uuid, ids uuid[], title text) returns text
language sql as $$
  select pg_temp.as_account(account,
    format('select api.create_group_chat(%L::uuid[], %L)::text', ids, title))
$$;

create function pg_temp.add(account uuid, conv text, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.add_to_group_chat(%L, %L)::text', conv, actor))
$$;

create function pg_temp.leave(account uuid, conv text) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.leave_conversation(%L)::text', conv))
$$;

create function pg_temp.send(account uuid, conv text, body text) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.send(%L, %L)::text', conv, body))
$$;

-- The texts the member sees in a conversation, oldest first.
create function pg_temp.texts(account uuid, conv text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(string_agg(text, %L order by created_at), %L) from api.list_messages(%L)',
    ',', '', conv))
$$;

-- One field of the member's list row for a conversation, or 'none'.
create function pg_temp.listed(account uuid, conv text, field text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce((select (%s)::text from api.list_conversations() where conversation_id = %L), %L)',
    field, conv, 'none'))
$$;

-- What a refusal could leave behind, as one comparable text.
create function pg_temp.footprint() returns text
language sql as $$
  select format('%s/%s/%s/%s',
    (select count(*) from messaging.conversations),
    (select count(*) from messaging.participants),
    (select count(*) from messaging.messages),
    (select count(*) from kernel.domain_events))
$$;

-- Inbox topics a message is broadcast to, sorted.
-- Text from a query on realtime.messages, run only where the table exists (a static
-- reference fails to plan on databases without it, even in a skipped branch).
create function pg_temp.rt(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  execute sql into result;
  return coalesce(result, '');
end $$;

create function pg_temp.topics(message text) returns text
language sql as $$
  select coalesce(string_agg(e.topic, ',' order by e.topic), '')
  from messaging.messages m, messaging.channel_events(m) e where m.message_id = message::uuid
$$;

-- The accounts a message.sent event names as recipients, sorted.
create function pg_temp.recipients(message text) returns text
language sql as $$
  select coalesce(string_agg(r->>'account', ',' order by r->>'account'), '')
  from kernel.domain_events e, jsonb_array_elements(e.payload->'recipients') r
  where e.event_type = 'message.sent' and e.payload->>'message_id' = message
$$;

-- People: a creates; b and c join; d blocked a; e has policy nobody; f has
-- policy following; n has policy nobody and tries to create; x is outside.
select tests.make_member() as a_id, tests.make_member() as b_id, tests.make_member() as c_id,
  tests.make_member() as d_id, tests.make_member() as e_id, tests.make_member() as f_id,
  tests.make_member() as n_id, tests.make_member() as x_id \gset
select actors.actor_of(:'a_id') as aa, actors.actor_of(:'b_id') as ba,
  actors.actor_of(:'c_id') as ca, actors.actor_of(:'d_id') as da, actors.actor_of(:'e_id') as ea,
  actors.actor_of(:'f_id') as fa, actors.actor_of(:'n_id') as na, actors.actor_of(:'x_id') as xa \gset
select pg_temp.as_account(:'d_id', format('select api.block(%L)::text', :'aa')) as ignored \gset
select pg_temp.as_account(:'e_id', 'select api.set_message_policy(''nobody'')::text') as ignored \gset
select pg_temp.as_account(:'f_id', 'select api.set_message_policy(''following'')::text') as ignored \gset
select pg_temp.as_account(:'n_id', 'select api.set_message_policy(''nobody'')::text') as ignored \gset

-- The limit ---------------------------------------------------------------------------

select is((select value from kernel.config where key = 'messaging.group_chat_max'), '10'::jsonb,
  'messaging.group_chat_max defaults to 10 (placeholder until Decision K40)');
select is(pg_temp.as_account(:'a_id', 'select api.group_chat_max()::text'), '10',
  'members can read the limit');
update kernel.config set value = '4' where key = 'messaging.group_chat_max';

select pg_temp.footprint() as before \gset
select is(pg_temp.create(:'a_id', array[:'ba', :'ca', :'xa', :'fa']::uuid[], 'Supper'),
  'kv:group_chat_too_large / {"max": 4}',
  'creating a chat above the limit is refused with the limit in the error');
select is(pg_temp.create(:'a_id', array[:'ba']::uuid[], 'Supper'), 'kv:invalid',
  'a group chat needs at least two other members');
select is(pg_temp.create(:'a_id', array[:'ba', :'ca']::uuid[], '   '), 'kv:invalid',
  'a group chat needs a title');
select is(pg_temp.create(:'a_id', array[:'ba', gen_random_uuid()]::uuid[], 'Supper'), 'kv:not_found',
  'an unknown member is not_found');
select is(pg_temp.create(:'a_id', array[:'ba', :'da']::uuid[], 'Supper'),
  'kv:not_accepting_messages', 'a member who blocked me cannot be put in my group chat');
select is(pg_temp.create(:'a_id', array[:'ba', :'ea']::uuid[], 'Supper'),
  'kv:not_accepting_messages', 'nor a member with policy nobody');
select is(pg_temp.create(:'a_id', array[:'ba', :'fa']::uuid[], 'Supper'),
  'kv:not_accepting_messages', 'nor a member with policy following who doesn''t follow me');
select is(pg_temp.create(:'n_id', array[:'ba', :'ca']::uuid[], 'Supper'), 'kv:messages_off',
  'a member with policy nobody can''t start a group chat');
insert into moderation.word_filter (term, list) values ('kvgrouphold', 'hold');
select is(pg_temp.create(:'a_id', array[:'ba', :'ca']::uuid[], 'The kvgrouphold supper'),
  'kv:blocked_term', 'a title the word filter would hold is refused');
select is(pg_temp.create(:'a_id', array[:'ba', :'ca']::uuid[], repeat('x', 81)), 'kv:invalid',
  'a title over 80 characters is refused');
select is(pg_temp.footprint(), :'before', 'a refused group chat creates and emits nothing');
select ok(pg_temp.create(:'a_id', array[:'ba', :'ca']::uuid[], repeat('x', 80)) ~ '^[0-9a-f-]{36}$',
  'a title of 80 characters is fine');

-- Creating -----------------------------------------------------------------------------

select pg_temp.create(:'a_id', array[:'ba', :'ca', :'ba', :'aa']::uuid[], '  Supper plans ')
  as g \gset
select ok(:'g' ~ '^[0-9a-f-]{36}$', 'a creates a group chat with b and c');
select is((select format('%s/%s/%s/%s', kind, title, state, direct_pair is null)
           from messaging.conversations where conversation_id = :'g'),
  'group_chat/Supper plans/active/t', 'it is a group chat with the trimmed title');
select is((select array_agg(actor_id order by actor_id) from messaging.participants
           where conversation_id = :'g' and left_at is null),
  (select array_agg(x order by x) from unnest(array[:'aa', :'ba', :'ca']::uuid[]) x),
  'the creator and each member once (duplicates and the creator in the list are ignored)');
select is((select payload from kernel.domain_events
           where event_type = 'conversation.opened' and payload->>'conversation_id' = :'g'),
  jsonb_build_object('conversation_id', :'g', 'kind', 'group_chat', 'opener_actor_id', :'aa',
    'participant_actor_ids', (select jsonb_agg(x order by x)
                              from unnest(array[:'ba', :'ca']::uuid[]) x)),
  'conversation.opened carries ids only');

select pg_temp.send(:'b_id', :'g', 'Who brings the bread?') as m1 \gset
select ok(:'m1' ~ '^[0-9a-f-]{36}$', 'each participant may write');
select is(pg_temp.recipients(:'m1'),
  (select string_agg(x::text, ',' order by x::text) from unnest(array[:'a_id', :'c_id']::uuid[]) x),
  'message.sent names every other participant');
select is(pg_temp.topics(:'m1'),
  (select string_agg('inbox:' || x::text, ',' order by 'inbox:' || x::text)
   from unnest(array[:'a_id', :'c_id']::uuid[]) x),
  'the message is broadcast to each other participant''s inbox');
select case when :'has_rt' then is(pg_temp.rt(format(
    $q$select count(*)::text from realtime.messages where payload->>'message_id' = %L$q$, :'m1')), '2',
    'sending calls realtime.send once per other participant')
  else skip('no realtime.messages in this database', 1) end;
select is(pg_temp.texts(:'a_id', :'g'), 'Who brings the bread?', 'participants read it');
select is(pg_temp.listed(:'a_id', :'g', 'kind || ''/'' || title || ''/'' || closed'),
  'group_chat/Supper plans/false', 'the list shows the group chat with its title');
select is(pg_temp.listed(:'a_id', :'g', 'coalesce(other_actor_id::text, ''-'')'), '-',
  'a group chat has no single other member');
select is(pg_temp.listed(:'a_id', :'g', 'unread_count'), '1', 'with its unread count');

-- Outsiders -----------------------------------------------------------------------------

select is(pg_temp.texts(:'x_id', :'g'), 'kv:not_found', 'a non-participant can''t read it');
select is(pg_temp.send(:'x_id', :'g', 'hi'), 'kv:not_found', 'or write in it');
select is(pg_temp.add(:'x_id', :'g', :'xa'), 'kv:not_found', 'or add to it');
select is(pg_temp.listed(:'x_id', :'g', 'kind'), 'none', 'and it isn''t in their list');

-- Adding --------------------------------------------------------------------------------

select pg_temp.footprint() as before \gset
select is(pg_temp.add(:'a_id', :'g', :'da'), 'kv:not_accepting_messages',
  'a member who blocked me cannot be added by me');
select is(pg_temp.add(:'a_id', :'g', :'fa'), 'kv:not_accepting_messages',
  'adding applies the added member''s policy (following, and they don''t follow me)');
select is(pg_temp.footprint(), :'before', 'a refused add changes and emits nothing');
select is(pg_temp.add(:'b_id', :'g', :'da'), '', 'another participant may add them');
select is((select payload from kernel.domain_events
           where event_type = 'conversation.participant_added' and payload->>'conversation_id' = :'g'),
  jsonb_build_object('conversation_id', :'g', 'actor_id', :'da', 'added_by_actor_id', :'ba'),
  'conversation.participant_added carries ids only');
select is(pg_temp.texts(:'d_id', :'g'), '', 'a member added later sees messages from when they joined');
select pg_temp.as_account(:'f_id', format('select api.follow(%L)::text', :'aa')) as ignored \gset
select is(pg_temp.add(:'a_id', :'g', :'fa'), 'kv:group_chat_too_large / {"max": 4}',
  'adding above the limit is refused with the limit');
select is(pg_temp.add(:'a_id', :'g', :'ca'), '', 'adding a current participant changes nothing');
select is((select count(*)::integer from messaging.participants where conversation_id = :'g'), 4,
  'still four participants');

-- Blocks inside a group ------------------------------------------------------------------

select pg_temp.send(:'d_id', :'g', 'I bring the bread') as m2 \gset
select pg_temp.send(:'a_id', :'g', 'I bring the coffee') as m3 \gset
select is(pg_temp.texts(:'c_id', :'g'), 'Who brings the bread?,I bring the bread,I bring the coffee',
  'others see every message');
select is(pg_temp.texts(:'a_id', :'g'), 'Who brings the bread?,I bring the coffee',
  'messages from a participant who blocked me are hidden for me');
select is(pg_temp.texts(:'d_id', :'g'), 'I bring the bread',
  'and mine from them (a block works both ways)');
select is(pg_temp.listed(:'d_id', :'g', 'last_text'), 'I bring the bread',
  'the list''s last message skips the blocked participant''s');
select is(pg_temp.listed(:'a_id', :'g', 'unread_count'), '1',
  'unread counts skip the blocked participant''s messages');
select is(pg_temp.recipients(:'m2'),
  (select string_agg(x::text, ',' order by x::text) from unnest(array[:'b_id', :'c_id']::uuid[]) x),
  'message.sent leaves out a participant with a block');
select is(pg_temp.topics(:'m2'),
  (select string_agg('inbox:' || x::text, ',' order by 'inbox:' || x::text)
   from unnest(array[:'b_id', :'c_id']::uuid[]) x),
  'and so does the broadcast');
select is(pg_temp.as_account(:'a_id', format('select api.mark_read(%L, %L)::text', :'g', :'m2')),
  'kv:not_found', 'a hidden message can''t be marked read');

-- Leaving --------------------------------------------------------------------------------

select is(pg_temp.leave(:'c_id', :'g'), '', 'a participant leaves');
select is((select payload from kernel.domain_events
           where event_type = 'conversation.left' and payload->>'conversation_id' = :'g'),
  jsonb_build_object('conversation_id', :'g', 'actor_id', :'ca', 'closed', false),
  'conversation.left carries ids only');
select is(pg_temp.texts(:'c_id', :'g'), 'kv:not_found', 'after leaving they can''t read it');
select is(pg_temp.send(:'c_id', :'g', 'hi'), 'kv:not_found', 'or write in it');
select is(pg_temp.listed(:'c_id', :'g', 'kind'), 'none', 'and it leaves their list');
select is(pg_temp.leave(:'c_id', :'g'), 'kv:not_found', 'leaving twice is not_found');
select is(pg_temp.add(:'a_id', :'g', :'fa'), '', 'with room again, a adds f');

select pg_temp.as_account(:'a_id', format('select api.open_direct(%L)::text', :'ba')) as dm \gset
select is(pg_temp.leave(:'a_id', :'dm'), 'kv:invalid', 'a direct conversation can''t be left');

-- Closing --------------------------------------------------------------------------------

select pg_temp.create(:'a_id', array[:'ba', :'ca']::uuid[], 'Small') as s \gset
select pg_temp.send(:'b_id', :'s', 'See you there') as ignored \gset
select is(pg_temp.leave(:'b_id', :'s'), '', 'b leaves');
select is((select state from messaging.conversations where conversation_id = :'s'), 'active',
  'two participants left: still open');
select is(pg_temp.leave(:'c_id', :'s'), '', 'c leaves');
select is((select state from messaging.conversations where conversation_id = :'s'), 'closed',
  'a chat left with one participant is closed');
select is((select payload->>'closed' from kernel.domain_events
           where event_type = 'conversation.left' and payload->>'actor_id' = :'ca'
             and payload->>'conversation_id' = :'s'), 'true', 'the last leave says it closed');
select is(pg_temp.send(:'a_id', :'s', 'anyone?'), 'kv:conversation_closed',
  'a closed chat takes no messages');
select is(pg_temp.add(:'a_id', :'s', :'ba'), 'kv:conversation_closed', 'and no new members');
select is(pg_temp.texts(:'a_id', :'s'), 'See you there', 'the one left can still read it');
select is(pg_temp.listed(:'a_id', :'s', 'closed'), 'true', 'and the list marks it closed');

-- Rejoining, a block made inside the chat, and the sender's own policy ----------------------

update kernel.config set value = '10' where key = 'messaging.group_chat_max';
select pg_temp.create(:'a_id', array[:'ba', :'ca']::uuid[], 'Rejoin') as r \gset
select pg_temp.send(:'c_id', :'r', 'c before') as ignored \gset
select pg_temp.send(:'b_id', :'r', 'b before') as ignored \gset
select is(pg_temp.leave(:'c_id', :'r'), '', 'c leaves a chat of three');
select pg_temp.send(:'b_id', :'r', 'b while away') as r1 \gset
select is(pg_temp.recipients(:'r1'), :'a_id',
  'leaving drops you from the next message.sent recipients');
select is(pg_temp.add(:'a_id', :'r', :'ca'), '', 'a member who left can be added again');
select is((select count(*)::integer from messaging.participants
           where conversation_id = :'r' and actor_id = :'ca' and left_at is null), 1,
  'and is a current participant again, in the same row');
select pg_temp.send(:'b_id', :'r', 'b after') as r2 \gset
select is(pg_temp.recipients(:'r2'),
  (select string_agg(x::text, ',' order by x::text) from unnest(array[:'a_id', :'c_id']::uuid[]) x),
  'and is a recipient again');
select is(pg_temp.texts(:'c_id', :'r'), 'c before,b after',
  'after rejoining they see their own old messages and new ones, not those from before or while away');
select pg_temp.send(:'c_id', :'r', 'c back') as ignored \gset
select pg_temp.as_account(:'b_id', format('select api.block(%L)::text', :'ca')) as ignored \gset
select is(pg_temp.texts(:'b_id', :'r'), 'b before,b while away,b after',
  'a block made inside the chat hides the blocked member''s messages from the blocker');
select is(pg_temp.texts(:'c_id', :'r'), 'c before,c back',
  'and the blocker''s from the blocked member, earlier ones included');
select is(pg_temp.texts(:'a_id', :'r'), 'c before,b before,b while away,b after,c back',
  'others still see both');
select pg_temp.as_account(:'a_id', 'select api.set_message_policy(''nobody'')::text') as ignored \gset
select is(pg_temp.send(:'a_id', :'r', 'off'), 'kv:messages_off',
  'a participant whose own policy is nobody can''t write in a group chat');

select ok(not has_function_privilege('service_role', 'messaging.ensure_realtime_policy()', 'execute'),
  'ensure_realtime_policy stays with the owner, as 0037 left it');
select is_empty($$select * from tests.invariant_violations()
                  where object ~ '(group_chat|leave_conversation)'$$,
  'the new RPCs keep the structural invariants');

select * from finish();
rollback;

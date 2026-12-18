-- K64: direct messages on the recipient's terms. A block and a policy refusal
-- give the same code; `following` lets in people the recipient follows and
-- people the recipient already wrote to; a refusal creates and emits nothing;
-- only participants read a conversation; unread counts skip the reader's own
-- messages; members with policy `nobody` can't write, and pages take no part.
begin;
select plan(62);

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

-- Run a text query read-only, as PostgREST runs a stable function.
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

create function pg_temp.open(account uuid, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.open_direct(%L)::text', actor))
$$;

create function pg_temp.send(account uuid, conv text, body text) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.send(%L, %L)::text', conv, body))
$$;

create function pg_temp.can(account uuid, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.can_message(%L)::text', actor))
$$;

create function pg_temp.policy(account uuid, p text) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.set_message_policy(%L)::text', p))
$$;

-- The caller's unread count for a conversation, or 'none' when it isn't listed.
create function pg_temp.unread(account uuid, conv text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce((select unread_count::text from api.list_conversations()
                      where conversation_id = %L), ''none'')', conv))
$$;

-- What a refusal could leave behind, as one comparable text.
create function pg_temp.footprint() returns text
language sql as $$
  select format('%s/%s/%s/%s/%s',
    (select count(*) from messaging.conversations),
    (select count(*) from messaging.participants),
    (select count(*) from messaging.messages),
    (select count(*) from kernel.domain_events),
    (select coalesce(sum(count), 0) from moderation.rate_counters where action_kind = 'message'))
$$;

-- People: a sender, a recipient who later follows them, a blocker, a member
-- with policy nobody, two people who chat, an outsider, and a page's manager.
select tests.make_member() as a_id, tests.make_member() as b_id, tests.make_member() as d_id,
  tests.make_member() as n_id, tests.make_member() as p_id, tests.make_member() as q_id,
  tests.make_member() as x_id, tests.make_member() as m_id \gset
select actors.actor_of(:'a_id') as aa_id, actors.actor_of(:'b_id') as ba_id, actors.actor_of(:'d_id') as da_id,
  actors.actor_of(:'n_id') as na_id, actors.actor_of(:'p_id') as pa_id, actors.actor_of(:'q_id') as qa_id \gset
insert into actors.actors (kind) values ('page') returning actor_id as id \gset page_
insert into actors.pages (actor_id, name) values (:'page_id', 'Bayou Radio');
insert into actors.page_roles (page_actor_id, account_id) values (:'page_id', :'m_id');
insert into moderation.word_filter (term, list) values ('gumbozzz', 'hold');

-- Policy -------------------------------------------------------------------------------

select is(pg_temp.as_account(:'b_id', 'select api.get_message_policy()'), 'everyone',
  'the policy is everyone until a member sets it');
select is(pg_temp.policy(:'b_id', 'friends'), 'kv:invalid', 'an unknown policy is refused');
select is(pg_temp.policy(:'b_id', 'following'), '', 'a member sets their policy');
select is(pg_temp.as_account(:'b_id', 'select api.get_message_policy()'), 'following',
  'and reads it back');
select is(
  (select payload from kernel.domain_events
   where event_type = 'message_policy.changed' order by id desc limit 1),
  jsonb_build_object('actor_id', :'ba_id'::uuid, 'policy', 'following'),
  'a policy change emits ids and the policy code only');
select is(pg_temp.policy(:'n_id', 'nobody'), '', 'another member turns messages off');
select tests.make_member() as id \gset s_
insert into messaging.message_policies values (actors.actor_of(:'s_id'), 'following');
insert into moderation.sanctions (account_id, kind, until)
values (:'s_id', 'suspension', now() + interval '3 days');
select is(
  array[pg_temp.policy(:'s_id', 'nobody'), pg_temp.policy(:'s_id', 'everyone')],
  array['kv:suspended', 'kv:suspended'],
  'a suspended member can neither tighten nor loosen their policy');

-- Refusals -----------------------------------------------------------------------------

insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'da_id', :'aa_id');
select pg_temp.footprint() as before \gset fp_

select is(pg_temp.open(:'a_id', :'ba_id'), 'kv:not_accepting_messages',
  'with policy following, a stranger is refused');
select is(pg_temp.open(:'a_id', :'da_id'), pg_temp.open(:'a_id', :'ba_id'),
  'a block gives the same code as a policy refusal');
select is(pg_temp.open(:'d_id', :'aa_id'), 'kv:not_accepting_messages',
  'the blocker is refused the same way');
select is(pg_temp.open(:'a_id', :'na_id'), 'kv:not_accepting_messages',
  'policy nobody refuses everyone, with the same code');
select is(pg_temp.open(:'n_id', :'aa_id'), 'kv:messages_off',
  'a member with policy nobody cannot start a conversation');
select is(pg_temp.open(:'a_id', :'page_id'), 'kv:not_accepting_messages',
  'a page cannot be messaged');
select is(pg_temp.open(:'a_id', :'aa_id'), 'kv:invalid', 'nobody opens a conversation with themselves');
select is(pg_temp.open(:'a_id', gen_random_uuid()), 'kv:not_found', 'an unknown actor is not found');
insert into moderation.hidden_subjects values ('profile', actors.actor_of(:'m_id'));
select is(array[pg_temp.open(:'a_id', actors.actor_of(:'m_id')), pg_temp.open(:'m_id', :'aa_id')],
  array['kv:not_accepting_messages', 'kv:not_accepting_messages'], 'a hidden profile can neither get nor send');
select is(pg_temp.footprint(), :'fp_before',
  'refused attempts create no conversation, message, event or rate count');

select is(
  array[pg_temp.can(:'a_id', :'ba_id'), pg_temp.can(:'a_id', :'da_id'),
        pg_temp.can(:'a_id', :'na_id'), pg_temp.can(:'n_id', :'aa_id'),
        pg_temp.can(:'a_id', :'page_id'), pg_temp.can(:'m_id', :'page_id')],
  array['false', 'false', 'false', 'false', 'false', 'false'],
  'can_message says no for each refusal, and for a page to its own manager');

-- Following, and the already-wrote exception ----------------------------------------

insert into graph.follows (follower_actor_id, followee_actor_id) values (:'ba_id', :'aa_id');
select is(pg_temp.can(:'a_id', :'ba_id'), 'true', 'once the recipient follows them, can_message says yes');
select pg_temp.open(:'a_id', :'ba_id') as id \gset ab_
select ok(:'ab_id' ~ '^[0-9a-f-]{36}$', 'and the same open_direct call works');
select is(pg_temp.open(:'a_id', :'ba_id'), :'ab_id', 'opening again reuses the conversation');
select is(pg_temp.open(:'b_id', :'aa_id'), :'ab_id', 'from either side');
select is(
  (select array_agg(actor_id order by actor_id) from messaging.participants
   where conversation_id = :'ab_id'),
  (select array_agg(x order by x) from unnest(array[:'aa_id'::uuid, :'ba_id'::uuid]) x),
  'a direct conversation has the two members as participants');

select pg_temp.send(:'a_id', :'ab_id', 'Hello there') as id \gset m1_
select ok(:'m1_id' ~ '^[0-9a-f-]{36}$', 'the sender writes');
select is(
  (select payload from kernel.domain_events where event_type = 'message.sent'
   order by id desc limit 1),
  jsonb_build_object('message_id', :'m1_id'::uuid, 'conversation_id', :'ab_id'::uuid,
    'sender_actor_id', :'aa_id'::uuid, 'state', 'sent',
    'recipients', jsonb_build_array(jsonb_build_object('account', :'b_id'::uuid, 'role', 'participant'))),
  'message.sent carries ids, the state and the other participant, never the text');
select is(array[pg_temp.send(:'a_id', :'ab_id', repeat('x', 2001)), pg_temp.send(:'a_id', :'ab_id', ' ')],
  array['kv:invalid', 'kv:invalid'], 'text over the maximum length, or blank, is invalid');

delete from graph.follows where follower_actor_id = :'ba_id' and followee_actor_id = :'aa_id';
select pg_temp.footprint() as before \gset fp2_
select is(pg_temp.send(:'a_id', :'ab_id', 'Still there?'), 'kv:not_accepting_messages',
  'after an unfollow the stranger is refused again');
select is(pg_temp.footprint(), :'fp2_before', 'and the refused send leaves nothing behind');
select ok(pg_temp.send(:'b_id', :'ab_id', 'Yes, hi') ~ '^[0-9a-f-]{36}$', 'the recipient answers');
select ok(pg_temp.send(:'a_id', :'ab_id', 'Good to hear') ~ '^[0-9a-f-]{36}$',
  'once the recipient wrote here, the sender may write back');
select is(pg_temp.can(:'a_id', :'ba_id'), 'true', 'and can_message agrees');

select is(pg_temp.policy(:'b_id', 'nobody'), '', 'the recipient tightens to nobody');
select is(pg_temp.send(:'b_id', :'ab_id', 'Hi'), 'kv:messages_off', 'and can no longer write either');
select is(pg_temp.send(:'a_id', :'ab_id', 'Hello?'), 'kv:not_accepting_messages',
  'nobody wins over the already-wrote exception');
select ok(pg_temp.as_account(:'a_id', format(
  'select count(*)::text from api.list_messages(%L)', :'ab_id')) = '3',
  'the conversation stays readable');
select is(pg_temp.policy(:'b_id', 'everyone'), '', 'the recipient opens up');
select ok(pg_temp.send(:'a_id', :'ab_id', 'Hello again') ~ '^[0-9a-f-]{36}$', 'and the sender may write');

insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'ba_id', :'aa_id');
select is(
  array[pg_temp.send(:'a_id', :'ab_id', 'Hm'), pg_temp.send(:'b_id', :'ab_id', 'Bye')],
  array['kv:not_accepting_messages', 'kv:not_accepting_messages'],
  'a block in an existing conversation stops both sides with the same code');
select is(array[pg_temp.as_account(:'a_id', format('select count(*)::text from api.list_messages(%L)', :'ab_id')),
  pg_temp.as_account(:'b_id', format('select count(*)::text from api.list_messages(%L)', :'ab_id'))],
  array['4', '4'], 'and both sides still read the history');

-- Participants only ----------------------------------------------------------------------

select is(pg_temp.as_account(:'x_id', format('select count(*)::text from api.list_messages(%L)', :'ab_id')),
  'kv:not_found', 'an outsider cannot list the messages');
select is(pg_temp.send(:'x_id', :'ab_id', 'Hi all'), 'kv:not_found', 'or write in it');
select is(pg_temp.as_account(:'x_id', format('select api.mark_read(%L, %L)::text', :'ab_id', :'m1_id')),
  'kv:not_found', 'or mark it read');
select is(pg_temp.unread(:'x_id', :'ab_id'), 'none', 'or see it in their list');
select is(pg_temp.as_account(:'x_id', 'select count(*)::text from messaging.messages'),
  'permission denied for schema messaging', 'and the tables are closed to members');
select is(pg_temp.as_account(:'x_id', 'select count(*)::text from api.list_messages(null)'),
  'kv:not_found', 'a missing conversation is not found');

-- Unread counts ----------------------------------------------------------------------------

select pg_temp.open(:'p_id', :'qa_id') as id \gset pq_
select pg_temp.send(:'p_id', :'pq_id', 'one') as id \gset u1_
select pg_temp.send(:'p_id', :'pq_id', 'two') as id \gset u2_
select pg_temp.send(:'q_id', :'pq_id', 'three') as id \gset u3_
select is(array[pg_temp.unread(:'q_id', :'pq_id'), pg_temp.unread(:'p_id', :'pq_id')],
  array['2', '1'], 'unread counts leave out the reader''s own messages');
select is(pg_temp.as_account(:'q_id', format('select api.mark_read(%L, %L)::text', :'pq_id', :'u2_id')),
  '', 'the reader marks up to a message read');
select is(pg_temp.unread(:'q_id', :'pq_id'), '0', 'which clears what came before it');
select is(pg_temp.as_account(:'q_id', format('select api.mark_read(%L, %L)::text', :'pq_id', :'u1_id')),
  '', 'marking an older message read');
select is(pg_temp.unread(:'q_id', :'pq_id'), '0', 'does not move the cursor back');
select is(pg_temp.as_account(:'q_id', format('select api.mark_read(%L, %L)::text', :'pq_id', :'m1_id')),
  'kv:not_found', 'a message from another conversation is not found');
select pg_temp.send(:'p_id', :'pq_id', 'four') as id \gset u4_
select is(pg_temp.unread(:'q_id', :'pq_id'), '1', 'a new message counts again');

select pg_temp.send(:'p_id', :'pq_id', 'a gumbozzz word') as id \gset held_
select is(
  array[(select state from messaging.messages where message_id = :'held_id'),
        pg_temp.unread(:'q_id', :'pq_id'),
        pg_temp.as_account(:'q_id', format('select count(*)::text from api.list_messages(%L)', :'pq_id')),
        pg_temp.as_account(:'p_id', format('select count(*)::text from api.list_messages(%L)', :'pq_id')),
        (select payload ->> 'recipients' from kernel.domain_events
         where payload ->> 'message_id' = :'held_id')],
  array['held', '1', '4', '5', '[]'],
  'a held message shows only to its sender, counts for nobody and notifies nobody');

-- Paging and read-only reads -----------------------------------------------------------------

insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
select :'pq_id', :'pa_id', 'filler ' || i, clock_timestamp() + make_interval(secs => i)
from generate_series(1, 35) i;
select pg_temp.as_account(:'q_id', format(
  'select count(*) || ''|'' || min(created_at) || ''|'' || (array_agg(message_id order by created_at))[1]
   from api.list_messages(%L)', :'pq_id')) as v \gset page1_
select split_part(:'page1_v', '|', 2) as at, split_part(:'page1_v', '|', 3) as id \gset cur_
select is(split_part(:'page1_v', '|', 1), '30', 'a page holds the 30 newest messages');
select is(pg_temp.as_account(:'q_id', format(
  'select count(*)::text || ''/'' || min(text) from api.list_messages(%L, %L, %L)',
  :'pq_id', :'cur_at', :'cur_id')),
  '9/filler 1', 'the next page holds the older messages, none twice');

create temp table pals as select tests.make_member() account from generate_series(1, 21);
with c as (insert into messaging.conversations (kind, direct_pair) select 'direct', array[least(o, x), greatest(o, x)]
    from (select actors.actor_of(account) o, actors.actor_of(:'x_id') x from pals) s returning *),
  p as (insert into messaging.participants select conversation_id, unnest(direct_pair) from c)
insert into messaging.messages (conversation_id, sender_actor_id, text) select conversation_id, direct_pair[1], 'hi' from c;
select is(array[pg_temp.as_account(:'x_id', 'select count(*)::text from api.list_conversations()'),
  pg_temp.as_account(:'x_id', format('select count(*)::text from api.list_conversations(%L, %L)', at, id)),
  pg_temp.as_account(:'x_id', format('select count(*)::text from api.list_conversations(%L)', at)),
  pg_temp.as_account(:'x_id', format('select count(*)::text from api.list_conversations(null, %L)', id))],
  array['20', '1', 'kv:invalid', 'kv:invalid'], 'conversations come 20 to a page; half a cursor is invalid')
from (select last_at at, last_message_id id from messaging.list_conversations(:'x_id', null, null)
      order by last_at limit 1) last_on_page;

select is(
  pg_temp.read_only(format('select pg_temp.as_account(%L, %L)', :'q_id', format(
    'select concat_ws(''/'', (select count(*) from api.list_conversations()),
       (select count(*) from api.list_messages(%L)), api.can_message(%L), api.get_message_policy())',
    :'pq_id', :'pa_id'))),
  '1/30/t/everyone', 'every read runs in a read-only transaction');

-- Reports and screening ---------------------------------------------------------------------

select message_id as id from messaging.messages where text = 'filler 20' \gset f20_
insert into moderation.hidden_subjects select 'message', message_id from messaging.messages where text = 'filler 18';
select is(array[pg_temp.unread(:'q_id', :'pq_id'), pg_temp.as_account(:'q_id', format(
  'select count(*)::text from api.list_messages(%L) where text = ''filler 18''', :'pq_id'))],
  array['35', '0'], 'a message hidden by a moderator leaves the list and the unread count');
select is(pg_temp.as_account(:'x_id', format(
  'select api.report(''message'', %L, ''spam'')::text', :'f20_id')),
  'kv:not_found', 'an outsider cannot report a message they cannot see');
select is(pg_temp.as_account(:'q_id', format(
  'select api.report(''message'', %L, ''spam'')::text', :'f20_id')), '', 'a participant reports one');
select is(
  (select array(select e ->> 'text' from jsonb_array_elements(v.snapshot -> 'messages') e)
   from moderation.evidence v join moderation.cases c on c.case_id = v.case_id
   where c.subject_type = 'message' and c.subject_id = :'f20_id'),
  array['filler 14', 'filler 15', 'filler 16', 'filler 17', 'filler 19', 'filler 20'],
  'the evidence is the message and the five visible before it');
select is(
  array[(select count(*)::text from moderation.screening_types where type = 'message'),
        pg_temp.as_account(null, format(
          'select count(*)::text from api.screening_subject(''message'', %L)', :'f20_id'))],
  array['0', 'kv:invalid'],
  'messages are never handed to the outside screening provider');

select * from finish();
rollback;

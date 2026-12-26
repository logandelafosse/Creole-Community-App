-- 0105: a message makes no notice for someone who has read it, or read past it, before it is
-- delivered. The others in the conversation still hear of it.
begin;
select plan(14);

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
-- A message, one second after the last one: its id.
create sequence pg_temp.tick;
create function pg_temp.say(account uuid, conv uuid) returns uuid language plpgsql as $$
declare
  id uuid := pg_temp.as_account(account, format('select api.send(%L, ''Hello'')::text', conv));
begin
  update messaging.messages set created_at = now() + make_interval(secs => nextval('pg_temp.tick'))
  where message_id = id;
  return id;
end $$;
create function pg_temp.read(account uuid, conv uuid, message uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select api.mark_read(%L, %L)::text', conv, message)) $$;
create function pg_temp.deliver(message uuid) returns text language sql as $$
  select pg_temp.as_account(null, format('select api.deliver_notifications(%s)::text',
    (select e.id from kernel.domain_events e
     where e.event_type = 'message.sent' and e.payload ->> 'message_id' = message::text))) $$;
create function pg_temp.told(message uuid) returns uuid[] language sql as $$
  select array(select n.recipient_account_id from notifications.notifications n
               where n.params ->> 'message_id' = message::text order by 1) $$;

select tests.make_member() as a_id, tests.make_member() as b_id, tests.make_member() as c_id \gset
select pg_temp.as_account(:'a_id', format('select api.open_direct(%L)::text', actors.actor_of(:'b_id'))) as id \gset d_

select pg_temp.say(:'a_id', :'d_id') as id \gset m1_
select is(pg_temp.read(:'b_id', :'d_id', :'m1_id'), '', 'the reader has the chat open and reads a message');
select is(pg_temp.deliver(:'m1_id'), '0', 'so its delivery makes no notice');
select is(pg_temp.told(:'m1_id'), '{}'::uuid[], 'in the inbox');
select pg_temp.say(:'a_id', :'d_id') as id \gset m2_
select is(pg_temp.deliver(:'m2_id'), '1', 'the next one, not read yet, does');
select is(pg_temp.told(:'m2_id'), array[:'b_id']::uuid[], 'for the reader');

-- Seen, so that a new notice would be a row of its own.
update notifications.notifications set seen_at = now();
select pg_temp.say(:'a_id', :'d_id') as id \gset m3_
select pg_temp.say(:'a_id', :'d_id') as id \gset m4_
select is(pg_temp.read(:'b_id', :'d_id', :'m4_id'), '', 'reading a later message');
select is(pg_temp.deliver(:'m3_id') || pg_temp.deliver(:'m4_id'), '00', 'covers the one before it');

select pg_temp.say(:'b_id', :'d_id') as id \gset m5_
select is(pg_temp.deliver(:'m5_id'), '1', 'the other person, who has read nothing, is told of an answer');

-- A read mark of another conversation doesn't count, nor someone else's of this one.
insert into messaging.conversations (kind, title) values ('group_chat', 'Porch') returning conversation_id as id \gset g_
insert into messaging.participants (conversation_id, actor_id)
select :'g_id', actors.actor_of(x) from unnest(array[:'a_id', :'b_id', :'c_id']::uuid[]) x;
select pg_temp.say(:'a_id', :'g_id') as id \gset m6_
select is(pg_temp.read(:'b_id', :'g_id', :'m6_id'), '', 'in a group chat, one of two reads a message');
select is(pg_temp.deliver(:'m6_id'), '1', 'one notice');
select is(pg_temp.told(:'m6_id'), array[:'c_id']::uuid[], 'for the other');
select pg_temp.say(:'a_id', :'g_id') as id \gset m7_
select pg_temp.say(:'a_id', :'d_id') as id \gset m8_
select is(pg_temp.read(:'b_id', :'d_id', :'m8_id'), '', 'reading a newer message elsewhere');
update notifications.notifications set seen_at = now();
select is(pg_temp.deliver(:'m7_id'), '2', 'leaves both of them with a notice here');
select is(pg_temp.deliver(:'m7_id'), '0', 'made once');

select * from finish();
rollback;

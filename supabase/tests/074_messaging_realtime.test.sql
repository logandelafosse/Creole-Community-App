-- K66 (database part): a new visible message is broadcast, ids only, to the
-- private channel conversation:<id> and to inbox:<account id> of each other
-- current participant; a held message is not; only current participants may
-- join a conversation channel, and only the member their own inbox.
--
-- The bare database image CI uses has an empty realtime schema (Realtime's own
-- migrations create realtime.messages and realtime.send), so the tests that
-- read realtime.messages are skipped there and run against the stand-ins in
-- scripts/db/local-shim.sql. Delivery itself is the two-session app test (K102).
begin;
select plan(25);

select to_regclass('realtime.messages') is not null as has_rt \gset

-- As the member, or as a visitor when `account` is null.
create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  if account is null then perform tests.set_anon(); else perform tests.set_member(account); end if;
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

create function pg_temp.may_join(account uuid, topic text) returns text
language sql as $$
  select pg_temp.as_account(account, format('select messaging.may_join(%L)::text', topic))
$$;

-- What Realtime does at join (realtime.authorize): insert a probe row for the
-- topic, then read it back as the member with realtime.topic set.
create function pg_temp.can_read(account uuid, topic text, ext text default 'broadcast')
returns text
language plpgsql as $$
declare
  probe uuid := gen_random_uuid();
  result text;
begin
  execute 'insert into realtime.messages (id, topic, extension) values ($1, $2, $3)'
    using probe, topic, ext;
  if account is null then perform tests.set_anon(); else perform tests.set_member(account); end if;
  perform set_config('realtime.topic', topic, true);
  execute 'select exists (select from realtime.messages where id = $1)::text' into result using probe;
  perform tests.reset_role();
  perform set_config('realtime.topic', '', true);
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- A query run as the member joined to `topic` (realtime.topic set).
create function pg_temp.joined(account uuid, topic text, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  perform set_config('realtime.topic', topic, true);
  execute sql into result;
  perform tests.reset_role();
  perform set_config('realtime.topic', '', true);
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  perform set_config('realtime.topic', '', true);
  return sqlerrm;
end $$;

-- Text from a query on realtime.messages (only run where the table exists).
create function pg_temp.rt(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  execute sql into result;
  return coalesce(result, '');
end $$;

select tests.make_member() as a_id, tests.make_member() as b_id, tests.make_member() as x_id \gset
select actors.actor_of(:'a_id') as aa_id, actors.actor_of(:'b_id') as ba_id \gset
insert into moderation.word_filter (term, list) values ('gumbozzz', 'hold');
select pg_temp.as_account(:'a_id', format('select api.open_direct(%L)::text', :'ba_id')) as id \gset ab_
select pg_temp.as_account(:'a_id', format('select api.send(%L, %L)::text', :'ab_id', 'Hello there'))
  as id \gset m1_
select pg_temp.as_account(:'a_id', format('select api.send(%L, %L)::text', :'ab_id', 'a gumbozzz word'))
  as id \gset held_

-- What is broadcast ----------------------------------------------------------------------

select is(
  (select array_agg(e.topic order by e.topic)
   from messaging.messages m, messaging.channel_events(m) e where m.message_id = :'m1_id'),
  array['conversation:' || :'ab_id', 'inbox:' || :'b_id'],
  'a new message goes to the conversation channel and the other member''s inbox, not the sender''s');
select is(
  (select array_agg(distinct e.payload)
   from messaging.messages m, messaging.channel_events(m) e where m.message_id = :'m1_id'),
  array[(select jsonb_build_object('message_id', m.message_id, 'conversation_id', m.conversation_id,
           'sender_actor_id', m.sender_actor_id, 'created_at', m.created_at)
         from messaging.messages m where m.message_id = :'m1_id')],
  'the payload is the ids and the time');
select is(
  (select bool_or(e.payload ? 'text')
   from messaging.messages m, messaging.channel_events(m) e where m.message_id = :'m1_id'),
  false, 'the payload carries no text');
select is(
  (select count(*)::integer
   from messaging.messages m, messaging.channel_events(m) e where m.message_id = :'held_id'),
  0, 'a held message is broadcast nowhere');

select case when :'has_rt' then is(pg_temp.rt(format(
    $q$select string_agg(topic || '/' || event || '/' || private || '/' || extension, ',' order by topic)
       from realtime.messages where payload ->> 'message_id' = %L$q$, :'m1_id')),
    format('conversation:%s/message.sent/true/broadcast,inbox:%s/message.sent/true/broadcast',
           :'ab_id', :'b_id'),
    'sending calls realtime.send for each channel, private, event message.sent')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(pg_temp.rt(format(
    $q$select bool_or(payload ? 'text' or payload::text like '%%Hello%%')::text
       from realtime.messages where payload ->> 'message_id' = %L$q$, :'m1_id')),
    'false', 'and no text reaches realtime.messages')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(pg_temp.rt(format(
    $q$select count(*)::text from realtime.messages where payload ->> 'message_id' = %L$q$,
    :'held_id')),
    '0', 'a held message calls realtime.send for no channel')
  else skip('no realtime.messages in this database', 1) end;
update messaging.messages set state = 'sent' where message_id = :'held_id';
select case when :'has_rt' then is(pg_temp.rt(format(
    $q$select count(*)::text from realtime.messages where payload ->> 'message_id' = %L$q$,
    :'held_id')),
    '2', 'once a held message is let through it is broadcast')
  else skip('no realtime.messages in this database', 1) end;

-- Who may join ----------------------------------------------------------------------------

select is(
  array[pg_temp.may_join(:'a_id', 'conversation:' || :'ab_id'),
        pg_temp.may_join(:'b_id', 'conversation:' || :'ab_id')],
  array['true', 'true'], 'both participants may join the conversation channel');
select is(pg_temp.may_join(:'x_id', 'conversation:' || :'ab_id'), 'false',
  'a non-participant may not');
select is(pg_temp.may_join(:'b_id', 'inbox:' || :'b_id'), 'true', 'a member may join their own inbox');
select is(pg_temp.may_join(:'x_id', 'inbox:' || :'b_id'), 'false', 'but nobody else''s');
select is(
  array[pg_temp.may_join(:'a_id', 'conversation:not-an-id'),
        pg_temp.may_join(:'a_id', 'conversation:' || upper(:'ab_id')),
        pg_temp.may_join(:'a_id', 'other:' || :'ab_id'),
        pg_temp.may_join(:'a_id', ''), pg_temp.may_join(:'a_id', null)],
  array['false', 'false', 'false', 'false', 'false'],
  'any other topic is refused without an error');
select tests.make_account() as id \gset pending_
select is(pg_temp.may_join(:'pending_id', 'inbox:' || :'pending_id'), 'false',
  'an account that may not take part may not join even its inbox');
select is(pg_temp.may_join(null, 'inbox:' || :'b_id'), 'permission denied for schema messaging',
  'a visitor cannot run the check');
select ok(not has_function_privilege('anon', 'messaging.may_join(text)', 'execute')
          and not has_function_privilege('public', 'messaging.may_join(text)', 'execute'),
  'and neither anon nor public may execute it');
select is(pg_temp.as_account(:'x_id', 'select count(*)::text from messaging.messages'),
  'permission denied for table messages', 'the messaging tables stay closed to members');

update messaging.participants set left_at = now()
where conversation_id = :'ab_id' and actor_id = :'ba_id';
select is(pg_temp.may_join(:'b_id', 'conversation:' || :'ab_id'), 'false',
  'a participant who left may no longer join');
select is(
  (select array_agg(e.topic order by e.topic)
   from messaging.messages m, messaging.channel_events(m) e where m.message_id = :'m1_id'),
  null, 'and gets no inbox event; with no one left to see it, the conversation gets none either');
update messaging.participants set left_at = null
where conversation_id = :'ab_id' and actor_id = :'ba_id';

-- The join policy on realtime.messages ---------------------------------------------------

select case when :'has_rt' then is(
    array[pg_temp.can_read(:'a_id', 'conversation:' || :'ab_id'),
          pg_temp.can_read(:'b_id', 'inbox:' || :'b_id')],
    array['true', 'true'], 'Realtime lets a participant join, and a member their inbox')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(
    array[pg_temp.can_read(:'x_id', 'conversation:' || :'ab_id'),
          pg_temp.can_read(:'x_id', 'inbox:' || :'b_id')],
    array['false', 'false'], 'and refuses a non-participant and another member''s inbox')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(pg_temp.can_read(null, 'conversation:' || :'ab_id'),
    'false', 'and a visitor')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(
    pg_temp.can_read(:'a_id', 'conversation:' || :'ab_id', 'presence'),
    'false', 'the channels carry broadcast only, not presence')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(
    pg_temp.joined(:'a_id', 'conversation:' || :'ab_id', format(
      'select count(*)::text from realtime.messages where topic = %L', 'inbox:' || :'b_id')),
    '0', 'a member joined to one channel reads no rows of another')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(
    pg_temp.joined(:'a_id', 'conversation:' || :'ab_id', format(
      $q$with i as (insert into realtime.messages (topic, extension) values (%L, 'broadcast')
                    returning 1)
         select count(*)::text from i$q$, 'conversation:' || :'ab_id')),
    'new row violates row-level security policy for table "messages"',
    'members cannot broadcast to the channel themselves')
  else skip('no realtime.messages in this database', 1) end;

select * from finish();
rollback;

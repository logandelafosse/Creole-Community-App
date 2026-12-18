-- K66 (database part): a new visible message is broadcast, ids only, to the
-- private channel inbox:<account id> of each other current participant who
-- may see it, may take part and has no block with the sender; a held message
-- is not; only the member may join their own inbox, and there is no
-- conversation channel.
--
-- The bare database image CI uses has an empty realtime schema (Realtime's own
-- migrations create realtime.messages and realtime.send), so the tests that
-- read realtime.messages are skipped there and run against the stand-ins in
-- scripts/db/local-shim.sql. Delivery itself is the two-session app test (K102).
begin;
select plan(35);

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

-- The realtime rows of scripts/db/verify.sql (run from the repository root).
create function pg_temp.verify_realtime(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  execute format(
    'select string_agg(chk, %L order by chk) from (%s) v(chk, obj) where chk like %L',
    ',', rtrim(sql, E'; \n'), 'realtime%')
    into result;
  return coalesce(result, '');
end $$;
\set verify_sql `cat scripts/db/verify.sql`

select tests.make_member() as a_id, tests.make_member() as b_id, tests.make_member() as x_id \gset
select actors.actor_of(:'a_id') as aa_id, actors.actor_of(:'b_id') as ba_id \gset
insert into moderation.word_filter (term, list) values ('gumbozzz', 'hold');
select pg_temp.as_account(:'a_id', format('select api.open_direct(%L)::text', :'ba_id')) as id \gset ab_
select pg_temp.as_account(:'a_id', format('select api.send(%L, %L)::text', :'ab_id', 'Hello there'))
  as id \gset m1_
select pg_temp.as_account(:'a_id', format('select api.send(%L, %L)::text', :'ab_id', 'a gumbozzz word'))
  as id \gset held_
select pg_temp.as_account(:'a_id', format('select api.send(%L, %L)::text', :'ab_id', 'more gumbozzz'))
  as id \gset held2_

-- What is broadcast ----------------------------------------------------------------------

select is(
  (select array_agg(e.topic order by e.topic)
   from messaging.messages m, messaging.channel_events(m) e where m.message_id = :'m1_id'),
  array['inbox:' || :'b_id'],
  'a new message goes to the other member''s inbox only: no conversation channel, not the sender''s');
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
    format('inbox:%s/message.sent/true/broadcast', :'b_id'),
    'sending calls realtime.send for the inbox, private, event message.sent')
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
    '1', 'once a held message is let through it is broadcast')
  else skip('no realtime.messages in this database', 1) end;

-- Who gets nothing ------------------------------------------------------------------------

update messaging.participants set left_at = now()
where conversation_id = :'ab_id' and actor_id = :'ba_id';
select is(
  (select array_agg(e.topic)
   from messaging.messages m, messaging.channel_events(m) e where m.message_id = :'m1_id'),
  null, 'a participant who left gets no event');
update messaging.participants set left_at = null
where conversation_id = :'ab_id' and actor_id = :'ba_id';

select identity.advance(:'b_id', 'suspend') as state \gset susp_
select is(
  (select array_agg(e.topic)
   from messaging.messages m, messaging.channel_events(m) e where m.message_id = :'m1_id'),
  null, 'a suspended recipient gets no event');
select is(pg_temp.may_join(:'b_id', 'inbox:' || :'b_id'), 'false',
  'and may not join their inbox');
select identity.advance(:'b_id', 'reinstate') as state \gset susp_

-- A held message let through after a block (by the server, as a release would be).
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'ba_id', :'aa_id');
update messaging.messages set state = 'sent' where message_id = :'held2_id';
select is(
  (select count(*)::integer
   from messaging.messages m, messaging.channel_events(m) e where m.message_id = :'held2_id'),
  0, 'a blocked pair gets no event for a held message let through');
select case when :'has_rt' then is(pg_temp.rt(format(
    $q$select count(*)::text from realtime.messages where payload ->> 'message_id' = %L$q$,
    :'held2_id')),
    '0', 'and realtime.send is not called for it')
  else skip('no realtime.messages in this database', 1) end;
delete from graph.blocks where blocker_actor_id = :'ba_id' and blocked_actor_id = :'aa_id';

insert into moderation.hidden_subjects values ('message', :'m1_id');
select is(
  (select count(*)::integer
   from messaging.messages m, messaging.channel_events(m) e where m.message_id = :'m1_id'),
  0, 'a message hidden by a moderator gets no event');
delete from moderation.hidden_subjects where subject_type = 'message' and subject_id = :'m1_id';
insert into moderation.hidden_subjects values ('profile', :'aa_id');
select is(
  (select count(*)::integer
   from messaging.messages m, messaging.channel_events(m) e where m.message_id = :'m1_id'),
  0, 'nor a message from a sender whose profile is hidden');
delete from moderation.hidden_subjects where subject_type = 'profile' and subject_id = :'aa_id';

-- Who may join ----------------------------------------------------------------------------

select is(pg_temp.may_join(:'b_id', 'inbox:' || :'b_id'), 'true', 'a member may join their own inbox');
select is(pg_temp.may_join(:'x_id', 'inbox:' || :'b_id'), 'false', 'but nobody else''s');
select is(
  array[pg_temp.may_join(:'a_id', 'conversation:' || :'ab_id'),
        pg_temp.may_join(:'b_id', 'conversation:' || :'ab_id')],
  array['false', 'false'], 'there is no conversation channel, even for its participants');
select is(
  array[pg_temp.may_join(:'a_id', 'inbox:not-an-id'),
        pg_temp.may_join(:'a_id', 'inbox:' || upper(:'a_id')),
        pg_temp.may_join(:'a_id', 'other:' || :'a_id'),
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
select ok(not has_function_privilege('authenticated', 'messaging.ensure_realtime_policy()', 'execute')
          and not has_function_privilege('anon', 'messaging.ensure_realtime_policy()', 'execute')
          and not has_function_privilege('public', 'messaging.ensure_realtime_policy()', 'execute')
          and not has_function_privilege('authenticated', 'messaging.broadcast_message()', 'execute'),
  'members cannot run ensure_realtime_policy or the trigger function');

-- The join policy on realtime.messages ---------------------------------------------------

select case when :'has_rt' then is(pg_temp.can_read(:'b_id', 'inbox:' || :'b_id'),
    'true', 'Realtime lets a member join their inbox')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(
    array[pg_temp.can_read(:'x_id', 'inbox:' || :'b_id'),
          pg_temp.can_read(:'a_id', 'conversation:' || :'ab_id')],
    array['false', 'false'], 'and refuses another member''s inbox and a conversation topic')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(pg_temp.can_read(null, 'inbox:' || :'b_id'),
    'false', 'and a visitor')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(
    pg_temp.can_read(:'b_id', 'inbox:' || :'b_id', 'presence'),
    'false', 'the channels carry broadcast only, not presence')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(
    pg_temp.joined(:'a_id', 'inbox:' || :'a_id', format(
      'select count(*)::text from realtime.messages where topic = %L', 'inbox:' || :'b_id')),
    '0', 'a member joined to their inbox reads no rows of another')
  else skip('no realtime.messages in this database', 1) end;
select case when :'has_rt' then is(
    pg_temp.joined(:'b_id', 'inbox:' || :'b_id', format(
      $q$with i as (insert into realtime.messages (topic, extension) values (%L, 'broadcast')
                    returning 1)
         select count(*)::text from i$q$, 'inbox:' || :'b_id')),
    'new row violates row-level security policy for table "messages"',
    'members cannot broadcast to the channel themselves')
  else skip('no realtime.messages in this database', 1) end;

-- The policy is re-applied, and verify reports it missing --------------------------------

select is(pg_temp.verify_realtime(:'verify_sql'), '',
  'verify reports no realtime problem after migrations');
select lives_ok('select messaging.ensure_realtime_policy()',
  'ensure_realtime_policy can run again (a no-op without realtime.messages)');
\if :has_rt
drop policy kv_messaging_join on realtime.messages;
\endif
select case when :'has_rt' then is(pg_temp.verify_realtime(:'verify_sql'),
    'realtime_join_policy', 'verify reports a missing join policy')
  else skip('no realtime.messages in this database', 1) end;
select messaging.ensure_realtime_policy() as v \gset ensure_
select case when :'has_rt' then is(
    array[pg_temp.verify_realtime(:'verify_sql'), pg_temp.can_read(:'b_id', 'inbox:' || :'b_id')],
    array['', 'true'], 'ensure_realtime_policy creates it again')
  else skip('no realtime.messages in this database', 1) end;
\if :has_rt
alter function realtime.send(jsonb, text, text, boolean) rename to send_moved;
\endif
select case when :'has_rt' then is(pg_temp.verify_realtime(:'verify_sql'),
    'realtime_send', 'verify reports a missing realtime.send')
  else skip('no realtime.messages in this database', 1) end;

select * from finish();
rollback;

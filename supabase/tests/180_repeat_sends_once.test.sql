-- 0150: a create call sent again with the key of the first is answered with the first result.
-- It adds no row, no event and no count against a limit; the same key with other values is
-- refused; a key belongs to one account and one call; a refused call keeps nothing; a call
-- without a key works as before; keys go after some days and with the account.
begin;
select plan(44);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select actors.actor_of(:'a_id') as actor \gset a_
select actors.actor_of(:'b_id') as actor \gset b_
insert into identity.active_days (account_id, day)
select a, current_date - i from generate_series(0, 39) i, unnest(array[:'a_id', :'b_id']::uuid[]) a;
select gen_random_uuid() as one, gen_random_uuid() as two, gen_random_uuid() as three \gset key_

create function pg_temp.post(account uuid, body text, key uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select row(c.*)::text from api.create_post(acting_as => %L, content_language => ''en'',
      text => %L, key => %L) c', actors.actor_of(account), body, key))
$$;
create function pg_temp.comment(account uuid, post uuid, body text, key uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select row(c.*)::text from api.add_comment(post => %L, text => %L, acting_as => %L, key => %L) c',
    post, body, actors.actor_of(account), key))
$$;
create function pg_temp.send(account uuid, conversation uuid, body text, key uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select api.send(conversation => %L, text => %L, key => %L)::text', conversation, body, key))
$$;
create function pg_temp.event(account uuid, title text, key uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select row(c.*)::text from api.create_event(input => %L, key => %L) c',
    jsonb_build_object('title', title, 'starts_at', now() + interval '5 days',
      'time_zone', 'America/Chicago', 'mode', 'online', 'online_url', 'https://example.com/m',
      'content_language', 'en'), key))
$$;
create function pg_temp.grp(account uuid, name text, key uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select api.create_group(name => %L, key => %L)::text', name, key))
$$;
-- Everything a first call leaves behind: events of the outbox, and counts against limits.
create function pg_temp.traces(account uuid) returns text
language sql as $$
  select (select count(*) from kernel.domain_events) || ' events, '
      || (select coalesce(sum(c.count), 0) from moderation.rate_counters c
          where c.account_id = traces.account) || ' counted'
$$;

-- Who may call ---------------------------------------------------------------------------
select ok((select relrowsecurity from pg_class where oid = 'kernel.request_keys'::regclass),
  'RLS is on for the keys');
select is((select count(*)::integer from pg_policies where tablename = 'request_keys'), 0,
  'and no policy opens them');
select ok(not exists (
    select from unnest(array['anon', 'authenticated', 'service_role']) r,
      unnest(array['select', 'insert', 'update', 'delete']) p
    where has_table_privilege(r, 'kernel.request_keys', p)),
  'no API role reads or writes the keys');
select ok(not exists (
    select from unnest(array['anon', 'authenticated', 'service_role']) r,
      unnest(array['kernel.first_result(uuid,text,uuid,jsonb)',
        'kernel.keep_result(uuid,text,uuid,jsonb)', 'kernel.prune_request_keys()']) f
    where has_function_privilege(r, f, 'execute')),
  'no API role runs the helpers');
select is(
  array(select p.proname || ':' || count(*) || ':'
          || bool_and(has_function_privilege('authenticated', p.oid, 'execute')) || ':'
          || bool_or(has_function_privilege('anon', p.oid, 'execute'))
        from pg_proc p where p.pronamespace = 'api'::regnamespace
          and p.proname in ('create_post', 'add_comment', 'send', 'create_event', 'create_group')
        group by p.proname order by p.proname::text collate "C"),
  array['add_comment:1:true:false', 'create_event:1:true:false', 'create_group:1:true:false',
        'create_post:1:true:false', 'send:1:true:false'],
  'each call has one signature, for members and not for visitors');
select is(
  array(select w.object from kernel.write_rpcs w where to_regprocedure(w.object) is null),
  '{}'::text[], 'every registered write names a function that exists');

-- A post ---------------------------------------------------------------------------------
select pg_temp.post(:'a_id', 'Once', :'key_one') as said \gset post_
select pg_temp.traces(:'a_id') as left \gset post_
select matches(:'post_said'::text, '^\([0-9a-f-]{36},published,\)$', 'the first call posts');
select is(pg_temp.post(:'a_id', 'Once', :'key_one'), :'post_said'::text,
  'a repeat answers what the first one answered');
select is((select count(*)::integer from content.posts where text = 'Once'), 1, 'one post is stored');
select is(pg_temp.traces(:'a_id'), :'post_left'::text, 'the repeat adds no event and no count');
select is(pg_temp.post(:'a_id', 'Once more', :'key_one'), 'kv:repeat_differs',
  'the same key with another text is refused');
select is((select count(*)::integer from content.posts where text = 'Once more'), 0,
  'and stores nothing');
select isnt(pg_temp.post(:'a_id', 'Once', :'key_two'), :'post_said'::text,
  'the same text with a new key is a new post');
select matches(pg_temp.post(:'b_id', 'Once', :'key_one'), '^\([0-9a-f-]{36},published,\)$',
  'another account''s call with the same key is its own');
select is((select count(*)::integer from content.posts where text = 'Once'), 3,
  'so three posts are stored');
select (select post_id from content.posts where account_id = :'b_id') as id \gset post_

-- Without a key, as an app from before this change calls.
select is(
  pg_temp.as_account(:'a_id', format('select state from api.create_post(%L, ''en'', ''Old'')', :'a_actor'))
  || pg_temp.as_account(:'a_id', format('select state from api.create_post(%L, ''en'', ''Old'')', :'a_actor')),
  'publishedpublished', 'a call without a key is taken each time');
select is((select count(*)::integer from content.posts where text = 'Old'), 2,
  'and stored each time');
select is((select count(*)::integer from kernel.request_keys where account_id = :'a_id'), 2,
  'with no key kept');

-- A comment -------------------------------------------------------------------------------
select pg_temp.comment(:'a_id', :'post_id', 'Hello', :'key_one') as said \gset comment_
select pg_temp.traces(:'a_id') as left \gset comment_
select matches(:'comment_said'::text, '^\([0-9a-f-]{36},published,\)$',
  'the key of a post is free for a comment');
select is(pg_temp.comment(:'a_id', :'post_id', 'Hello', :'key_one'), :'comment_said'::text,
  'a repeated comment answers the first');
select is((select count(*)::integer from content.comments), 1, 'one comment is stored');
select is(pg_temp.traces(:'a_id'), :'comment_left'::text, 'with one event and one count');
select is(pg_temp.comment(:'a_id', :'post_id', 'Hello there', :'key_one'), 'kv:repeat_differs',
  'another comment needs another key');

-- A message -------------------------------------------------------------------------------
select pg_temp.as_account(:'b_id', format('select api.open_direct(%L)::text', :'a_actor')) as id \gset chat_
select pg_temp.send(:'b_id', :'chat_id', 'Hi', :'key_one') as said \gset message_
select pg_temp.traces(:'b_id') as left \gset message_
select matches(:'message_said'::text, '^[0-9a-f-]{36}$', 'a message is sent');
select is(pg_temp.send(:'b_id', :'chat_id', 'Hi', :'key_one'), :'message_said'::text,
  'a repeated message answers the first');
select is((select count(*)::integer from messaging.messages where text = 'Hi'), 1,
  'one message is stored');
select is(pg_temp.traces(:'b_id'), :'message_left'::text, 'with one event and one count');
select is(pg_temp.send(:'b_id', :'chat_id', 'Hi again', :'key_one'), 'kv:repeat_differs',
  'another message needs another key');

-- An event -------------------------------------------------------------------------------
select pg_temp.event(:'a_id', 'Supper', :'key_one') as said \gset event_
select pg_temp.traces(:'a_id') as left \gset event_
select matches(:'event_said'::text, '^\([0-9a-f-]{36},[0-9a-f-]{36},published,\)$', 'an event is created');
select is(pg_temp.event(:'a_id', 'Supper', :'key_one'), :'event_said'::text,
  'a repeated event answers the first');
select is(
  (select count(*) || ':' || count(distinct e.post_id) from events.events e where title = 'Supper'),
  '1:1', 'one event is stored, with one post');
select is(pg_temp.traces(:'a_id'), :'event_left'::text, 'with the events and counts of one');
select is(pg_temp.event(:'a_id', 'Dinner', :'key_one'), 'kv:repeat_differs',
  'another event needs another key');

-- A group --------------------------------------------------------------------------------
select pg_temp.grp(:'a_id', 'Cooks', :'key_one') as said \gset group_
select pg_temp.traces(:'a_id') as left \gset group_
select matches(:'group_said'::text, '^[0-9a-f-]{36}$', 'a group is created');
select is(pg_temp.grp(:'a_id', 'Cooks', :'key_one'), :'group_said'::text,
  'a repeated group answers the first');
select is(
  (select count(*)::text || ':' || (select count(*) from groups.memberships)
   from groups.groups where name = 'Cooks'), '1:1', 'one group is stored, with one owner');
select is(pg_temp.traces(:'a_id'), :'group_left'::text, 'with one event and one count');
select is(pg_temp.grp(:'a_id', 'Bakers', :'key_one'), 'kv:repeat_differs',
  'another group needs another key');

-- Refused, and suspended ------------------------------------------------------------------
select matches(
  pg_temp.post(:'a_id', '  ', :'key_three') || pg_temp.post(:'a_id', 'Now', :'key_three'),
  '^kv:invalid\([0-9a-f-]{36},published,\)$',
  'a refused call keeps nothing: its key can be used for what goes through');
insert into moderation.sanctions (account_id, kind, until)
values (:'a_id', 'suspension', now() + interval '1 day');
select is(pg_temp.post(:'a_id', 'Once', :'key_one'), :'post_said'::text,
  'a member suspended since still hears that the first one went through');
select is(pg_temp.post(:'a_id', 'Later', gen_random_uuid()), 'kv:suspended',
  'and can''t post anything new');

-- What is kept, and for how long -------------------------------------------------------------
select ok(not exists (
    select from kernel.request_keys r
    where r.result::text ~ '(Once|Now|Hello|Hi|Supper|Cooks)' or r.result is null),
  'a key keeps ids and states, never text');
update kernel.request_keys set created_at = now() - interval '8 days'
where account_id = :'a_id' and action = 'create_post' and key = :'key_two';
select (select count(*) from kernel.request_keys) as n \gset before_
select ops.prune_tick() as id \gset run_
select is(
  (select r.status || ':' || (r.stats ->> 'request_keys_deleted') from kernel.job_runs r
   where r.id = :run_id) || ':' || (:before_n - (select count(*) from kernel.request_keys)),
  'ok:1:1', 'the daily prune deletes a key after seven days and says so; newer ones stay');
select kernel.forget(:'a_id');
select is(array(select distinct r.account_id from kernel.request_keys r), array[:'b_id'::uuid],
  'an erased account''s keys go with it');

select * from finish();
rollback;

-- 0122: what a suspended member can still do, and that anyone can block or mute one.
begin;
select plan(29);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.call(account uuid, fn text, id uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select ''ok'' from (select api.%I(%L)) x', fn, id)) $$;
create function pg_temp.post(account uuid) returns uuid language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(%L, ''en'', ''Hello'')', actors.actor_of(account)))::uuid $$;
create function pg_temp.comment(account uuid, post uuid) returns uuid language sql as $$
  select pg_temp.as_account(account, format(
    'select comment_id::text from api.add_comment(%L, ''Hi'', %L)', post, actors.actor_of(account)))::uuid $$;
create function pg_temp.edge(rel regclass, x uuid, y uuid) returns boolean language plpgsql as $$
declare found boolean;
begin
  execute format('select exists (select from %s t where (t.*)::text like %L)', rel,
    '(' || actors.actor_of(x) || ',' || actors.actor_of(y) || ',%') into found;
  return found;
end $$;
create function pg_temp.state(account uuid) returns text language sql as $$
  select access_state from identity.accounts where account_id = account $$;

-- s is suspended by a moderator, m; a is a member; d has asked to delete their account.
select tests.make_member() as id \gset s_
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset d_
select tests.make_member() as id \gset m_
insert into identity.roles (account_id, role) values (:'m_id', 'moderator');
insert into groups.groups (name, visibility, join_policy) values ('Porch', 'public', 'open')
returning group_id as id \gset g_
insert into groups.groups (name, visibility, join_policy) values ('Kitchen', 'public', 'open')
returning group_id as id \gset own_
insert into groups.memberships (group_id, actor_id, role) values
  (:'g_id', actors.actor_of(:'a_id'), 'owner'), (:'g_id', actors.actor_of(:'s_id'), 'member'),
  (:'own_id', actors.actor_of(:'s_id'), 'owner');
select pg_temp.call(:'s_id', 'follow', actors.actor_of(:'a_id')) as _ \gset
select pg_temp.post(:'s_id') as id \gset sp_
select pg_temp.post(:'a_id') as id \gset ap_
select pg_temp.comment(:'s_id', :'ap_id') as id \gset sc_
select pg_temp.as_account(:'s_id', format('select post_id::text from api.create_event(%L)',
  jsonb_build_object('title', 'Supper', 'starts_at',
    to_char(now() + interval '3 days', 'YYYY-MM-DD"T"HH24:MI:SSOF'), 'time_zone', 'America/Chicago',
    'mode', 'in_person', 'place', 'The hall', 'content_language', 'en'))) as id \gset se_
select pg_temp.as_account(:'m_id', format(
  'select api.act(%L, ''suspend'', ''A note'', %L)::text',
  jsonb_build_object('subject_type', 'post', 'subject_id', :'sp_id'), now() + interval '3 days'));
select pg_temp.as_account(:'d_id', 'select api.request_deletion()::text') as _ \gset
select is(array[pg_temp.state(:'s_id'), pg_temp.state(:'d_id')],
  array['suspended', 'deletion_pending'], 'one member is suspended, one is leaving');

-- What the suspended member can do.
select is(pg_temp.call(:'s_id', 'mute', actors.actor_of(:'a_id')), 'ok', 'mute someone');
select ok(pg_temp.edge('graph.mutes', :'s_id', :'a_id'), 'which holds');
select is(pg_temp.call(:'s_id', 'unmute', actors.actor_of(:'a_id')), 'ok', 'undo it');
select ok(not pg_temp.edge('graph.mutes', :'s_id', :'a_id'), 'which holds too');
select is(pg_temp.call(:'s_id', 'unfollow', actors.actor_of(:'a_id')), 'ok', 'unfollow');
select ok(not pg_temp.edge('graph.follows', :'s_id', :'a_id'), 'and the follow is gone');
select is(pg_temp.call(:'s_id', 'block', actors.actor_of(:'a_id')), 'ok', 'block someone');
select ok(pg_temp.edge('graph.blocks', :'s_id', :'a_id'), 'which holds');
select is(pg_temp.call(:'s_id', 'unblock', actors.actor_of(:'a_id')), 'ok', 'undo it');
select ok(not pg_temp.edge('graph.blocks', :'s_id', :'a_id'), 'which holds too');
select is(pg_temp.call(:'s_id', 'leave', :'g_id'), 'ok', 'leave a group');
select is((select count(*) from groups.memberships where group_id = :'g_id'), 1::bigint, 'and is out of it');
select is(pg_temp.call(:'s_id', 'delete_comment', :'sc_id'), 'ok', 'delete their comment');
select is(pg_temp.call(:'s_id', 'delete_post', :'sp_id'), 'ok', 'delete their post');
select is(array[(select state from content.comments where comment_id = :'sc_id'),
                (select state from content.posts where post_id = :'sp_id')],
  array['deleted', 'deleted'], 'and both are gone');

-- What stays refused.
select is(pg_temp.call(:'s_id', 'delete_post', :'ap_id'), 'kv:not_found', 'not another''s post');
select is(pg_temp.call(:'s_id', 'delete_post', :'se_id'), 'kv:invalid', 'nor an event''s post while it is on');
select is(pg_temp.call(:'s_id', 'leave', :'own_id'), 'kv:owner_must_hand_over', 'an owner hands over first');
select is(pg_temp.call(:'s_id', 'block', actors.actor_of(:'s_id')), 'kv:invalid', 'nobody blocks themselves');
select is(pg_temp.call(:'s_id', 'follow', actors.actor_of(:'a_id')), 'kv:not_active', 'no new follow');
select is(pg_temp.as_account(:'s_id', 'select count(*)::text from api.get_timeline(''everyone'')'),
  'kv:not_active', 'and no reading');

-- Blocking and muting someone who is not active now.
select is(pg_temp.call(:'a_id', 'block', actors.actor_of(:'s_id')), 'ok', 'a member blocks someone suspended');
select is(pg_temp.call(:'a_id', 'mute', actors.actor_of(:'d_id')), 'ok', 'mutes someone who is leaving');
select is(pg_temp.call(:'a_id', 'follow', actors.actor_of(:'d_id')), 'kv:not_found', 'but does not follow them');
select is(array[pg_temp.call(:'a_id', 'block', gen_random_uuid()), pg_temp.call(:'a_id', 'mute', gen_random_uuid())],
  array['kv:not_found', 'kv:not_found'], 'nor block or mute nobody');
update moderation.sanctions set starts_at = now() - interval '4 days', until = now() - interval '1 minute'
where account_id = :'s_id';
update identity.accounts set state_changed_at = now() - interval '4 days' where account_id = :'s_id';
select moderation.end_suspensions() as _ \gset
select is(pg_temp.state(:'s_id'), 'active', 'the suspension ends');
select is(pg_temp.as_account(:'s_id', format('select api.open_direct(%L)::text', actors.actor_of(:'a_id'))),
  'kv:not_accepting_messages', 'and the block is there');

-- Others are asked for what they were: active, with the rules accepted.
select tests.make_account() as id \gset gate_
select is(array[pg_temp.call(:'gate_id', 'block', actors.actor_of(:'a_id')),
                pg_temp.call(:'gate_id', 'leave', :'g_id'),
                pg_temp.call(:'gate_id', 'delete_post', :'ap_id'),
                pg_temp.call(:'d_id', 'unfollow', actors.actor_of(:'a_id'))],
  array['kv:not_active', 'kv:not_active', 'kv:not_active', 'kv:not_active'],
  'an account at the gate, or one waiting for deletion, does none of this');

select * from finish();
rollback;

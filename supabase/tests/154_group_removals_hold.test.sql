-- 0124: someone removed from a group comes back only with an organizer's yes, and a private
-- group is always joined by asking.
begin;
select plan(26);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.join_group(account uuid, grp uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select api.join(%L)', grp)) $$;
create function pg_temp.leave(account uuid, grp uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select ''ok'' from (select api.leave(%L)) x', grp)) $$;
create function pg_temp.remove(account uuid, grp uuid, who uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select ''ok'' from (select api.remove_member(%L, %L)) x',
    grp, actors.actor_of(who))) $$;
create function pg_temp.decide(account uuid, grp uuid, who uuid, yes boolean) returns text language sql as $$
  select pg_temp.as_account(account, format('select ''ok'' from (select api.decide_join_request(%L, %L)) x',
    (select request_id from groups.join_requests r
     where r.group_id = grp and r.actor_id = actors.actor_of(who) and r.state = 'pending'), yes)) $$;
-- policy/role/requested/may join/may post, as the group page reads them.
create function pg_temp.view(account uuid, grp uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select concat_ws(''/'', join_policy, coalesce(my_role, ''-''), requested, may_join, may_post)
     from api.group_view(%L)', grp)) $$;
create function pg_temp.mk(account uuid, visibility text, policy text) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select (api.create_group(''A group'', null, null, %L, %L) is not null)::text', visibility, policy)) $$;

select tests.make_member() as id \gset o_
select tests.make_member() as id \gset p_
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
insert into groups.groups (name, visibility, join_policy) values ('Porch', 'public', 'open')
returning group_id as id \gset g_
insert into groups.memberships (group_id, actor_id, role) values
  (:'g_id', actors.actor_of(:'o_id'), 'owner'), (:'g_id', actors.actor_of(:'p_id'), 'organizer');

-- A removal holds.
select is(pg_temp.join_group(:'a_id', :'g_id'), 'joined', 'anyone joins an open group');
select is(pg_temp.leave(:'a_id', :'g_id'), 'ok', 'leaves it');
select is(pg_temp.join_group(:'a_id', :'g_id'), 'joined', 'and joins again: leaving is no removal');
select is(pg_temp.remove(:'p_id', :'g_id', :'a_id'), 'ok', 'an organizer removes them');
select is(pg_temp.view(:'a_id', :'g_id'), 'approval/-/f/t/f', 'the group page offers them to ask');
select is(pg_temp.view(:'b_id', :'g_id'), 'open/-/f/t/f', 'and others to join');
select is(pg_temp.join_group(:'a_id', :'g_id'), 'requested', 'joining is a request now');
select is(pg_temp.view(:'a_id', :'g_id'), 'approval/-/t/f/f', 'which waits');
select is(pg_temp.join_group(:'a_id', :'g_id'), 'requested', 'asking twice is one request');
select is(
  (select jsonb_agg(payload -> 'recipient_actor_ids') from kernel.domain_events
   where event_type = 'group.join_requested' and payload ->> 'group_id' = :'g_id'),
  (select jsonb_build_array(jsonb_agg(actor_id order by actor_id)) from groups.memberships where group_id = :'g_id'),
  'that the organizers hear of once');
select is(pg_temp.as_account(:'a_id', format('select state from api.create_post(%L, ''en'', ''Hi'', "group" => %L)',
  actors.actor_of(:'a_id'), :'g_id')), 'kv:forbidden', 'no posting meanwhile');
select is(pg_temp.leave(:'a_id', :'g_id'), 'ok', 'the request can be withdrawn');
select is(pg_temp.join_group(:'a_id', :'g_id'), 'requested', 'which does not end the removal');
select is(pg_temp.decide(:'o_id', :'g_id', :'a_id', false), 'ok', 'an organizer declines');
select is(pg_temp.join_group(:'a_id', :'g_id'), 'requested', 'and they can only ask again');
select is(pg_temp.decide(:'b_id', :'g_id', :'a_id', true), 'kv:forbidden', 'nobody but an organizer says yes');
select is(pg_temp.decide(:'o_id', :'g_id', :'a_id', true), 'ok', 'one does');
select is(pg_temp.view(:'a_id', :'g_id'), 'open/member/f/f/t', 'they are a member again');
select is(pg_temp.leave(:'a_id', :'g_id') || pg_temp.join_group(:'a_id', :'g_id'), 'okjoined',
  'and the removal is forgotten');
select is(pg_temp.join_group(:'b_id', :'g_id'), 'joined', 'nothing changes for anyone else');

-- Someone removed twice.
select is(pg_temp.remove(:'o_id', :'g_id', :'a_id'), 'ok', 'removed again');
select is(pg_temp.join_group(:'a_id', :'g_id') || pg_temp.decide(:'p_id', :'g_id', :'a_id', true)
  || pg_temp.remove(:'p_id', :'g_id', :'a_id') || pg_temp.join_group(:'a_id', :'g_id'),
  'requestedokokrequested', 'each removal needs a yes of its own');

-- The table is the server's.
select is(array[pg_temp.as_account(:'a_id', 'select count(*)::text from groups.removals')],
  array['permission denied for table removals'], 'members can''t read who was removed');

-- Private groups.
insert into identity.roles (account_id, role) values (:'o_id', 'admin');
select is(pg_temp.mk(:'o_id', 'private', 'open'), 'kv:invalid', 'a private group anyone can join is refused');
select is(array[pg_temp.mk(:'o_id', 'private', 'approval'), pg_temp.mk(:'o_id', 'public', 'approval'),
                pg_temp.mk(:'o_id', 'public', 'open')], array['true', 'true', 'true'], 'the other three are not');
select throws_ok(format('update groups.groups set visibility = ''private'' where group_id = %L', :'g_id'),
  '23514', null, 'nor can an open group become private and stay open');

select * from finish();
rollback;

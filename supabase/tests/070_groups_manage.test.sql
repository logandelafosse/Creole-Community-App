-- K58: group member management. Only an organizer of that group lists and
-- decides its join requests; only the owner names or removes co-organizers;
-- the owner can't be removed or demoted; a removed member loses a private
-- group's posts at once; each decision and removal emits an event with ids only.
begin;
select plan(53);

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

-- The pending requests as names, oldest first, or the error.
create function pg_temp.requests(account uuid, g uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(string_agg(coalesce(name, ''-''), '','' order by created_at), '''')
     from api.list_join_requests(%L)', g))
$$;

-- Run a text query in a read-only subtransaction, as PostgREST runs a stable
-- function, then roll the subtransaction back so the test goes on read-write.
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

create function pg_temp.decide(account uuid, request uuid, approve boolean) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select api.decide_join_request(%L, %L)::text', request, approve))
$$;

create function pg_temp.remove(account uuid, g uuid, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.remove_member(%L, %L)::text', g, actor))
$$;

create function pg_temp.organizer(account uuid, g uuid, actor uuid, turn_on boolean)
returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select api.set_organizer(%L, %L, %L)::text', g, actor, turn_on))
$$;

create function pg_temp.role(g uuid, actor uuid) returns text
language sql as $$
  select coalesce((select role from groups.memberships where group_id = g and actor_id = actor),
                  'none')
$$;

create function pg_temp.last_event(kind text) returns jsonb
language sql as $$
  select payload from kernel.domain_events where event_type = kind order by id desc limit 1
$$;

-- People: the owner, a co-organizer, a second co-organizer, a member, two
-- people asking to join, the owner of another group and someone asking to join
-- it, an outsider, an account still in the gate, and a suspended organizer.
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset g_
select tests.make_member() as id \gset g2_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset r_
select tests.make_member() as id \gset d_
select tests.make_member() as id \gset z_
select tests.make_member() as id \gset q_
select tests.make_member() as id \gset x_
select tests.make_account() as id \gset gate_
select tests.make_member() as id \gset s_
update actors.member_profiles set display_name = 'Rae' where actor_id = actors.actor_of(:'r_id');
update actors.member_profiles set display_name = 'Dot' where actor_id = actors.actor_of(:'d_id');
update actors.member_profiles set display_name = 'Quin' where actor_id = actors.actor_of(:'q_id');

insert into groups.groups (name, visibility, join_policy)
values ('Quiet Room', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.groups (name, visibility, join_policy)
values ('Other Room', 'private', 'approval') returning group_id as id \gset other_
insert into groups.groups (name, visibility, join_policy, state)
values ('Gone Room', 'private', 'approval', 'deleted') returning group_id as id \gset gone_
insert into groups.memberships (group_id, actor_id, role) values
  (:'priv_id', actors.actor_of(:'o_id'), 'owner'),
  (:'priv_id', actors.actor_of(:'g_id'), 'organizer'),
  (:'priv_id', actors.actor_of(:'g2_id'), 'organizer'),
  (:'priv_id', actors.actor_of(:'m_id'), 'member'),
  (:'priv_id', actors.actor_of(:'s_id'), 'organizer'),
  (:'other_id', actors.actor_of(:'z_id'), 'owner'),
  (:'gone_id', actors.actor_of(:'o_id'), 'owner');
insert into moderation.sanctions (account_id, kind, until)
values (:'s_id', 'suspension', now() + interval '3 days');
insert into content.posts (author_actor_id, account_id, text, group_id, content_language)
values (actors.actor_of(:'o_id'), :'o_id', 'quiet post', :'priv_id', 'en')
returning post_id as id \gset post_

select pg_temp.as_account(:'r_id', format('select api.join(%L)', :'priv_id'));
select pg_temp.as_account(:'d_id', format('select api.join(%L)', :'priv_id'));
select pg_temp.as_account(:'q_id', format('select api.join(%L)', :'other_id'));
select request_id as id from groups.join_requests
where actor_id = actors.actor_of(:'r_id') \gset rreq_
select request_id as id from groups.join_requests
where actor_id = actors.actor_of(:'d_id') \gset dreq_
select request_id as id from groups.join_requests
where actor_id = actors.actor_of(:'q_id') \gset qreq_
-- Requests made in one transaction share now(); give them an order.
update groups.join_requests set created_at = now() - interval '2 hours' where request_id = :'rreq_id';
update groups.join_requests set created_at = now() - interval '1 hour' where request_id = :'dreq_id';

-- Listing requests ------------------------------------------------------------------
select is(pg_temp.requests(:'o_id', :'priv_id'), 'Rae,Dot',
  'the owner lists the group''s pending requests, oldest first');
select is(pg_temp.requests(:'g_id', :'priv_id'), 'Rae,Dot', 'a co-organizer lists them too');
select is(pg_temp.read_only(format('select pg_temp.requests(%L, %L)', :'o_id', :'priv_id')),
  'Rae,Dot', 'an organizer lists them in a read-only transaction');
select is(pg_temp.requests(:'m_id', :'priv_id'), 'kv:forbidden', 'a member may not');
select is(pg_temp.requests(:'z_id', :'priv_id'), 'kv:forbidden',
  'the organizer of another group may not');
select is(pg_temp.requests(:'x_id', :'priv_id'), 'kv:forbidden', 'an outsider may not');
select is(pg_temp.requests(:'o_id', :'gone_id'), 'kv:forbidden',
  'nobody organizes a deleted group');
select is(pg_temp.requests(:'z_id', :'other_id'), 'Quin',
  'each organizer sees only their own group''s requests');

-- Deciding requests -----------------------------------------------------------------
select is(array[
    pg_temp.decide(:'m_id', :'rreq_id', true),
    pg_temp.decide(:'z_id', :'rreq_id', true),
    pg_temp.decide(:'x_id', :'rreq_id', true),
    pg_temp.decide(:'o_id', :'qreq_id', true)],
  array['kv:forbidden', 'kv:forbidden', 'kv:forbidden', 'kv:forbidden'],
  'only an organizer of that group may decide its requests');
select is(pg_temp.role(:'priv_id', actors.actor_of(:'r_id')), 'none',
  'and the refused calls let nobody in');
select is(pg_temp.decide(:'s_id', :'rreq_id', true), 'kv:suspended',
  'a suspended organizer is stopped by admit');
select is(pg_temp.decide(:'o_id', gen_random_uuid(), true), 'kv:not_found',
  'an unknown request is not found');

select is(pg_temp.decide(:'g_id', :'rreq_id', true), '', 'a co-organizer approves a request');
select is(pg_temp.role(:'priv_id', actors.actor_of(:'r_id')), 'member',
  'approving makes the requester a member');
select is((select row(state, decided_at is not null)::text from groups.join_requests
           where request_id = :'rreq_id'), '(approved,t)', 'the request is marked approved');
select is(pg_temp.as_account(:'r_id', format(
    'select row(member_count, my_role, may_read)::text from api.group_view(%L)', :'priv_id')),
  '(6,member,t)', 'the member count grows and the new member reads the group');
select is(pg_temp.last_event('group.join_decided'), jsonb_build_object(
    'request_id', :'rreq_id'::uuid, 'group_id', :'priv_id'::uuid,
    'actor_id', actors.actor_of(:'r_id'), 'approved', true,
    'by_actor_id', actors.actor_of(:'g_id'),
    'recipient_actor_ids', jsonb_build_array(actors.actor_of(:'r_id'))),
  'group.join_decided goes to the requester, with ids only');
select is(pg_temp.decide(:'o_id', :'rreq_id', false), 'kv:already_decided',
  'a request already decided can''t be decided again');

select is(pg_temp.decide(:'o_id', :'dreq_id', false), '', 'the owner declines a request');
select is(pg_temp.role(:'priv_id', actors.actor_of(:'d_id')) || '|' ||
  (select state from groups.join_requests where request_id = :'dreq_id'), 'none|declined',
  'declining lets nobody in and marks the request declined');
select is(pg_temp.last_event('group.join_decided') -> 'approved', 'false'::jsonb,
  'and says so in the event');
select is(pg_temp.requests(:'o_id', :'priv_id'), '', 'no requests are left pending');

-- A withdrawn request, a request to a deleted group, and one from an actor
-- that is no longer active.
insert into groups.join_requests (group_id, actor_id, state, decided_at)
values (:'priv_id', actors.actor_of(:'x_id'), 'withdrawn', now())
returning request_id as id \gset wreq_
insert into groups.join_requests (group_id, actor_id)
values (:'gone_id', actors.actor_of(:'x_id'))
returning request_id as id \gset goreq_
select tests.make_member() as id \gset i_
insert into groups.join_requests (group_id, actor_id)
values (:'priv_id', actors.actor_of(:'i_id'))
returning request_id as id \gset ireq_
update actors.actors set status = 'inactive' where actor_id = actors.actor_of(:'i_id');
select is(pg_temp.decide(:'o_id', :'wreq_id', true), 'kv:already_decided',
  'a withdrawn request can''t be decided');
select is(pg_temp.decide(:'o_id', :'goreq_id', true) || '|' ||
  pg_temp.role(:'gone_id', actors.actor_of(:'x_id')), 'kv:forbidden|none',
  'a request to a deleted group can''t be decided');
select is(pg_temp.decide(:'o_id', :'ireq_id', true) || '|' ||
  pg_temp.role(:'priv_id', actors.actor_of(:'i_id')) || '|' ||
  (select state from groups.join_requests where request_id = :'ireq_id'),
  'kv:not_found|none|pending', 'a requester who is no longer active can''t be approved');

-- Removing members --------------------------------------------------------------------
select is(pg_temp.as_account(:'r_id', format(
    'select string_agg(text, '','') from api.get_timeline(''group'', %L)', :'priv_id')),
  'quiet post', 'a member reads the private group''s posts');
select is(array[
    pg_temp.remove(:'m_id', :'priv_id', actors.actor_of(:'r_id')),
    pg_temp.remove(:'z_id', :'priv_id', actors.actor_of(:'r_id')),
    pg_temp.remove(:'x_id', :'priv_id', actors.actor_of(:'r_id'))],
  array['kv:forbidden', 'kv:forbidden', 'kv:forbidden'],
  'a member, another group''s organizer and an outsider may not remove anyone');
select is(pg_temp.remove(:'g_id', :'priv_id', actors.actor_of(:'o_id')), 'kv:owner_role_fixed',
  'nobody can remove the owner');
select is(array[
    pg_temp.remove(:'g_id', :'priv_id', actors.actor_of(:'g_id')),
    pg_temp.remove(:'o_id', :'priv_id', actors.actor_of(:'o_id')),
    pg_temp.role(:'priv_id', actors.actor_of(:'g_id'))],
  array['kv:invalid', 'kv:invalid', 'organizer'],
  'an organizer or the owner can''t remove themselves here (they use leave)');
select is(pg_temp.remove(:'g_id', :'priv_id', actors.actor_of(:'g2_id')), 'kv:forbidden',
  'a co-organizer may not remove another organizer');
select is(pg_temp.remove(:'o_id', :'priv_id', actors.actor_of(:'x_id')), 'kv:not_found',
  'removing someone who isn''t a member is not found');

select is(pg_temp.remove(:'g_id', :'priv_id', actors.actor_of(:'r_id')), '',
  'a co-organizer removes a member');
select is(pg_temp.role(:'priv_id', actors.actor_of(:'r_id')), 'none', 'their membership is gone');
select is(pg_temp.as_account(:'r_id', format(
    'select string_agg(text, '','') from api.get_timeline(''group'', %L)', :'priv_id')),
  'kv:private_group', 'the removed member loses the private group''s posts at once');
select is(pg_temp.as_account(:'r_id', format(
    'select coalesce(unavailable, text) from api.get_post(%L)', :'post_id')),
  pg_temp.as_account(:'x_id', format(
    'select coalesce(unavailable, text) from api.get_post(%L)', :'post_id')),
  'and reads a post there no more than an outsider does');
select is(pg_temp.as_account(:'r_id', format(
    'select row(member_count, my_role, may_read)::text from api.group_view(%L)', :'priv_id')),
  '(5,,f)', 'the group page shows them outside, with one member fewer');
select is(pg_temp.last_event('group.member_removed'), jsonb_build_object(
    'group_id', :'priv_id'::uuid, 'actor_id', actors.actor_of(:'r_id'),
    'by_actor_id', actors.actor_of(:'g_id')),
  'group.member_removed carries ids only');
select is(pg_temp.remove(:'o_id', :'priv_id', actors.actor_of(:'g2_id')), '',
  'the owner removes a co-organizer');

-- Naming organizers ---------------------------------------------------------------------
select is(array[
    pg_temp.organizer(:'g_id', :'priv_id', actors.actor_of(:'m_id'), true),
    pg_temp.organizer(:'m_id', :'priv_id', actors.actor_of(:'m_id'), true),
    pg_temp.organizer(:'z_id', :'priv_id', actors.actor_of(:'m_id'), true)],
  array['kv:forbidden', 'kv:forbidden', 'kv:forbidden'],
  'only the owner names organizers: not a co-organizer, a member or another owner');
select is(pg_temp.role(:'priv_id', actors.actor_of(:'m_id')), 'member', 'so the role is unchanged');
select is(pg_temp.organizer(:'o_id', :'priv_id', actors.actor_of(:'m_id'), true), '',
  'the owner names a member organizer');
select is(pg_temp.role(:'priv_id', actors.actor_of(:'m_id')), 'organizer', 'who is now one');
select is(pg_temp.last_event('group.organizer_set'), jsonb_build_object(
    'group_id', :'priv_id'::uuid, 'actor_id', actors.actor_of(:'m_id'), 'organizer', true,
    'by_actor_id', actors.actor_of(:'o_id')),
  'group.organizer_set carries ids only');
select is(pg_temp.organizer(:'o_id', :'priv_id', actors.actor_of(:'m_id'), false) || '|' ||
  pg_temp.role(:'priv_id', actors.actor_of(:'m_id')), '|member',
  'the owner removes an organizer, who stays a member');
select count(*) as n from kernel.domain_events where event_type = 'group.organizer_set' \gset before_
select is(pg_temp.organizer(:'o_id', :'priv_id', actors.actor_of(:'m_id'), false) || '|' ||
  (select count(*) from kernel.domain_events where event_type = 'group.organizer_set'),
  '|' || :'before_n', 'making a member a member again changes nothing and emits no event');
select is(pg_temp.organizer(:'o_id', :'priv_id', actors.actor_of(:'o_id'), false) || '|' ||
  pg_temp.role(:'priv_id', actors.actor_of(:'o_id')), 'kv:owner_role_fixed|owner',
  'the owner can''t be demoted');
select is(pg_temp.organizer(:'o_id', :'priv_id', actors.actor_of(:'x_id'), true), 'kv:not_found',
  'an outsider can''t be named organizer');
select actors.upsert_organization('test', 'p70', 'Town Hall') as id \gset page_
insert into groups.memberships (group_id, actor_id) values (:'priv_id', :'page_id');
select is(pg_temp.organizer(:'o_id', :'priv_id', :'page_id', true) || '|' ||
  pg_temp.role(:'priv_id', :'page_id'), 'kv:invalid|member', 'a page can''t be named organizer');

-- Who may call ----------------------------------------------------------------------------
select is(array[
    pg_temp.requests(:'gate_id', :'priv_id'),
    pg_temp.decide(:'gate_id', :'qreq_id', true),
    pg_temp.remove(:'gate_id', :'priv_id', actors.actor_of(:'m_id')),
    pg_temp.organizer(:'gate_id', :'priv_id', actors.actor_of(:'m_id'), true)],
  array['kv:not_active', 'kv:not_active', 'kv:not_active', 'kv:not_active'],
  'an account still in the gate is refused by all four');

create function pg_temp.as_nobody(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  perform set_config('role', 'authenticated', true);
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;
select is(array[
    pg_temp.as_nobody(format('select count(*)::text from api.list_join_requests(%L)', :'priv_id')),
    pg_temp.as_nobody(format('select api.decide_join_request(%L, true)::text', :'qreq_id')),
    pg_temp.as_nobody(format('select api.remove_member(%L, %L)::text', :'priv_id',
                             actors.actor_of(:'m_id'))),
    pg_temp.as_nobody(format('select api.set_organizer(%L, %L, true)::text', :'priv_id',
                             actors.actor_of(:'m_id')))],
  array['kv:unauthenticated', 'kv:unauthenticated', 'kv:unauthenticated', 'kv:unauthenticated'],
  'a caller with no account is refused by all four');
select is(array(
    select f from unnest(array[
      'api.list_join_requests(uuid)', 'api.decide_join_request(uuid,boolean)',
      'api.remove_member(uuid,uuid)', 'api.set_organizer(uuid,uuid,boolean)']) f
    where has_function_privilege('anon', f, 'execute')
       or has_function_privilege('public', f, 'execute')),
  '{}'::text[], 'neither anon nor public may call them');
select is(pg_temp.as_account(:'o_id', format(
    'select groups.remove_member(%L, %L, %L)::text', :'o_id', :'priv_id',
    actors.actor_of(:'m_id'))),
  'permission denied for function remove_member', 'members cannot call the module function');
select is(array(
    select f from unnest(array[
      'api.decide_join_request(uuid,boolean)', 'api.remove_member(uuid,uuid)',
      'groups.decide_join_request(uuid,uuid,boolean)', 'groups.remove_member(uuid,uuid,uuid)']) f
    where not exists (select from kernel.write_rpcs w where w.object = f)),
  '{}'::text[], 'deciding and removing are registered as writes');

select * from finish();
rollback;

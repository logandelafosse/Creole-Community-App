-- K44: groups, memberships, join requests, joining and leaving, search.
begin;
select plan(62);

-- Search counts every group: start without the two that 0061 seeds.
delete from groups.groups where group_id = any (groups.seed_group_ids());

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

-- Signed in as `authenticated` with no account, like 050's admit(null, ...).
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

create function pg_temp.join_group(account uuid, g uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.join(%L)', g))
$$;

create function pg_temp.leave_group(account uuid, g uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select ''ok'' from (select api.leave(%L)) x', g))
$$;

create function pg_temp.card(account uuid, g uuid) returns text
language sql as $$
  select coalesce(pg_temp.as_account(account, format(
    'select row(name, description, photo_media_id, visibility, join_policy, member_count,
                my_role, requested)::text
     from api.get_group(%L)', g)), 'none')
$$;

create function pg_temp.found(account uuid, search text) returns text
language sql as $$
  select coalesce(pg_temp.as_account(account, format(
    'select string_agg(name, '','' order by name) from api.search_groups(%L)', search)), '')
$$;

-- People: an owner, an organizer, a member, someone who was removed, an
-- outsider, and the owner of another group.
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset r_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset x_
select tests.make_member() as id \gset n_
select tests.make_member() as id \gset p_
select actors.actor_of(:'o_id') as id \gset oa_
select actors.actor_of(:'r_id') as id \gset ra_
select actors.actor_of(:'m_id') as id \gset ma_
select actors.actor_of(:'x_id') as id \gset xa_
select actors.actor_of(:'n_id') as id \gset na_
select actors.actor_of(:'p_id') as id \gset pa_
select gen_random_uuid() as id \gset photo_

-- Groups are made directly here; create_group comes with a later issue.
insert into groups.groups (name, description, photo_media_id, visibility, join_policy)
values ('Night Owls', 'Late evening study sessions', :'photo_id', 'private', 'approval')
returning group_id as id \gset priv_
insert into groups.groups (name, description, visibility, join_policy)
values ('Zoë''s Reading Circle', 'Books and coffee on Saturdays', 'public', 'open')
returning group_id as id \gset pub_
insert into groups.groups (name, description, visibility, join_policy)
values ('Chloe Garden Club', 'Vegetables and flowers', 'public', 'open')
returning group_id as id \gset other_

insert into groups.memberships (group_id, actor_id, role) values
  (:'priv_id', :'oa_id', 'owner'),
  (:'priv_id', :'ra_id', 'organizer'),
  (:'priv_id', :'ma_id', 'member'),
  (:'priv_id', :'xa_id', 'member'),
  (:'other_id', :'pa_id', 'owner');
-- Removed: the row goes when an organizer removes a member.
delete from groups.memberships where group_id = :'priv_id' and actor_id = :'xa_id';

-- can_view and can_post --------------------------------------------------------
select is(
  array[groups.can_view(:'o_id', :'priv_id'), groups.can_view(:'m_id', :'priv_id'),
        groups.can_view(:'n_id', :'priv_id'), groups.can_view(:'x_id', :'priv_id')],
  array[true, true, false, false],
  'a private group''s posts: owner and member yes, non-member and removed member no');
select is(
  array[groups.can_view(:'n_id', :'pub_id'), groups.can_view(:'x_id', :'pub_id')],
  array[true, true], 'anyone may read a public group''s posts');
select is(
  array[groups.can_post(:'o_id', :'priv_id'), groups.can_post(:'m_id', :'priv_id'),
        groups.can_post(:'n_id', :'priv_id'), groups.can_post(:'x_id', :'priv_id')],
  array[true, true, false, false],
  'owner and member may post; non-member and removed member may not');
select is(groups.can_post(:'n_id', :'pub_id'), false,
  'reading a public group is not posting in it: non-members may not post');

-- Organizer rights stay in their own group ------------------------------------
select is(
  array[groups.is_organizer(:'o_id', :'priv_id'), groups.is_organizer(:'r_id', :'priv_id'),
        groups.is_organizer(:'m_id', :'priv_id'), groups.is_organizer(:'n_id', :'priv_id')],
  array[true, true, false, false], 'the owner and organizers organize; members do not');
select is(
  array[groups.is_organizer(:'r_id', :'other_id'), groups.is_organizer(:'p_id', :'priv_id')],
  array[false, false], 'organizer rights are limited to their own group');
select is(
  (select authority_fn::text from moderation.scopes where kind = 'group'),
  'groups.is_organizer(uuid,uuid)', 'the group moderation scope checks is_organizer');
select is(
  array(select groups.member_group_ids(:'m_id')), array[:'priv_id'::uuid],
  'member_group_ids lists the member''s groups');
select is(cardinality(array(select groups.member_group_ids(:'x_id'))), 0,
  'and none for a removed member');

-- A member can't test someone else's membership through the predicates.
select is(
  pg_temp.as_account(:'n_id', format('select groups.can_view(%L, %L)::text', :'m_id', :'priv_id')),
  'false', 'the predicates answer only about the caller');
select is(
  pg_temp.as_account(:'m_id', format('select groups.can_view(%L, %L)::text', :'m_id', :'priv_id')),
  'true', 'and do answer about the caller');
select is(
  pg_temp.as_account(:'n_id', format(
    'select array[groups.is_organizer(%L, %L), groups.can_post(%L, %L)]::text',
    :'o_id', :'priv_id', :'m_id', :'priv_id')),
  '{f,f}', 'is_organizer and can_post answer false about someone else');
select is(
  pg_temp.as_account(:'n_id', format(
    'select count(*)::text from groups.member_group_ids(%L)', :'m_id')),
  '0', 'member_group_ids lists nothing for someone else');

-- A private group's card -------------------------------------------------------
select is(pg_temp.card(:'n_id', :'priv_id'),
  format('("Night Owls","Late evening study sessions",%s,private,approval,3,,f)', :'photo_id'),
  'a non-member sees a private group''s name, description, photo and member count');
select is(pg_temp.card(:'r_id', :'priv_id'),
  format('("Night Owls","Late evening study sessions",%s,private,approval,3,organizer,f)',
         :'photo_id'),
  'a member sees their own role');
select is(
  array[pg_temp.as_account(:'r_id', format('select may_post::text from api.get_group(%L)', :'priv_id')),
        pg_temp.as_account(:'n_id', format('select may_post::text from api.get_group(%L)', :'priv_id'))],
  array['true', 'false'], 'the card says whether I may post: a member yes, a non-member no');
select is(pg_temp.card(:'n_id', gen_random_uuid()), 'none', 'an unknown group has no card');
select is(
  pg_temp.as_account(:'n_id', 'select count(*)::text from groups.memberships'),
  'permission denied for table memberships', 'a non-member cannot read the member list');
select is(
  pg_temp.as_account(:'m_id', 'select count(*)::text from groups.memberships'),
  'permission denied for table memberships', 'members read no table directly either');
select is(
  pg_temp.as_account(:'m_id', 'select count(*)::text from groups.join_requests'),
  'permission denied for table join_requests', 'nor the join requests');
select is(
  pg_temp.as_account(:'n_id', 'select count(*)::text from groups.groups'),
  'permission denied for table groups', 'nor the groups table');
select is(
  pg_temp.as_account(:'n_id',
    'select row(name, member_count, my_role)::text from api.search_groups(''owls'')'),
  '("Night Owls",3,)', 'search lists a private group''s card with its count and no members');

-- Joining ---------------------------------------------------------------------
select is(pg_temp.join_group(:'n_id', :'pub_id'), 'joined', 'an open group is joined in one call');
select is(
  (select role from groups.memberships where group_id = :'pub_id' and actor_id = :'na_id'),
  'member', 'as a member');
select is(pg_temp.join_group(:'n_id', :'pub_id'), 'joined', 'joining again is still joined');
select is(
  (select count(*)::integer from groups.memberships where group_id = :'pub_id'), 1,
  'with no second row');
select is(groups.can_post(:'n_id', :'pub_id'), true, 'a new member may post');

select is(pg_temp.join_group(:'n_id', :'priv_id'), 'requested',
  'an approval group returns requested');
select is(
  (select count(*)::integer from groups.memberships
   where group_id = :'priv_id' and actor_id = :'na_id'),
  0, 'and makes no membership');
select is(
  (select array[count(*)::text, min(state)] from groups.join_requests
   where group_id = :'priv_id' and actor_id = :'na_id'),
  array['1', 'pending'], 'but one pending request');
select is(
  (select array(select jsonb_array_elements_text(e.payload -> 'recipient_actor_ids') order by 1)
   from kernel.domain_events e
   where e.event_type = 'group.join_requested' and e.payload ->> 'group_id' = :'priv_id'),
  (select array_agg(a order by a) from unnest(array[:'oa_id', :'ra_id']) a),
  'group.join_requested goes to the owner and organizers');
select is(pg_temp.join_group(:'n_id', :'priv_id'), 'requested',
  'asking again while pending is still requested');
select is(
  (select array[
     (select count(*)::integer from groups.join_requests
      where group_id = :'priv_id' and actor_id = :'na_id'),
     (select count(*)::integer from kernel.domain_events where event_type = 'group.join_requested')]),
  array[1, 1], 'with no new request and no new event');
select is(pg_temp.card(:'n_id', :'priv_id'),
  format('("Night Owls","Late evening study sessions",%s,private,approval,3,,t)', :'photo_id'),
  'the card shows my pending request');
select is(pg_temp.join_group(:'m_id', :'priv_id'), 'joined', 'a member who joins is joined');
select is(pg_temp.join_group(:'n_id', gen_random_uuid()), 'kv:not_found',
  'an unknown group is not found');

-- Joining is refused --------------------------------------------------------------
select tests.make_member() as id \gset s_
select tests.make_member() as id \gset l_
select tests.make_account() as id \gset gate_
select is(pg_temp.as_nobody(format('select api.join(%L)', :'pub_id')), 'kv:unauthenticated',
  'joining without an account is refused');
select is(pg_temp.join_group(:'gate_id', :'pub_id'), 'kv:not_active',
  'an account still in the gate cannot join');
insert into moderation.sanctions (account_id, kind, until)
values (:'s_id', 'suspension', now() + interval '3 days');
select is(pg_temp.join_group(:'s_id', :'pub_id'), 'kv:suspended',
  'a suspended member cannot join');
update kernel.config set value = '{"count": 1, "period_seconds": 3600}'
where key = 'moderation.limit_join_group_new';
select is(
  array[pg_temp.join_group(:'l_id', :'pub_id'), pg_temp.join_group(:'l_id', :'other_id')],
  array['joined', 'kv:rate_limited'], 'joining past the rate limit is refused');
update kernel.config set value = '{"count": 20, "period_seconds": 86400}'
where key = 'moderation.limit_join_group_new';
select is(
  (select count(*)::integer from groups.memberships m
   join actors.actors a using (actor_id)
   where a.account_id in (:'s_id', :'gate_id') or (a.account_id = :'l_id' and m.group_id = :'other_id')),
  0, 'and no refused join makes a membership');

-- Leaving ---------------------------------------------------------------------
select is(pg_temp.leave_group(:'o_id', :'priv_id'), 'kv:owner_must_hand_over',
  'an owner cannot leave without handing over ownership');
select is(groups.is_organizer(:'o_id', :'priv_id'), true, 'and is still the owner');
select is(pg_temp.leave_group(:'m_id', :'priv_id'), 'ok', 'a member leaves');
select is(groups.can_view(:'m_id', :'priv_id'), false, 'and no longer reads the private group');
select is(pg_temp.leave_group(:'n_id', :'priv_id'), 'ok', 'leaving withdraws a pending request');
select is(pg_temp.card(:'n_id', :'priv_id'),
  format('("Night Owls","Late evening study sessions",%s,private,approval,2,,f)', :'photo_id'),
  'so nothing is pending and the count drops');

-- Wiring ------------------------------------------------------------------------
select ok(
  exists (select from media.referrers
          where table_schema = 'groups' and table_name = 'groups' and column_name = 'photo_media_id'),
  'media clean-up keeps group photos');
select is(
  (select count(*)::integer from kernel.config where key like 'moderation.limit_join_group_%'),
  3, 'joining has a rate limit for each trust tier');

-- Search ------------------------------------------------------------------------
select is(pg_temp.found(:'n_id', 'zoe'), 'Zoë''s Reading Circle',
  'search without accents finds a name with them');
select is(pg_temp.found(:'n_id', 'Chloë'), 'Chloe Garden Club',
  'search with accents finds a name without them');
select is(pg_temp.found(:'n_id', 'EVENING'), 'Night Owls',
  'search reads descriptions, ignores case, and lists private groups');
select is(
  pg_temp.as_account(:'n_id', format(
    'select string_agg(name, '','') from api.search_groups(null, %L, %L, 1)',
    'Chloe Garden Club', :'other_id')),
  'Night Owls', 'search pages on from the last name and id');

insert into groups.groups (name, description, visibility, join_policy) values
  ('100% Volunteers', 'Weekend help', 'public', 'open'),
  ('Under_score Crew', 'Code night', 'public', 'open');
select is(pg_temp.found(:'n_id', '%'), '100% Volunteers', 'a % in the search is taken literally');
select is(pg_temp.found(:'n_id', '_'), 'Under_score Crew', 'and so is an _');
select is(
  (select indexdef from pg_indexes where schemaname = 'groups' and indexname = 'groups_name_order'),
  'CREATE INDEX groups_name_order ON groups.groups USING btree (kernel."normalize"(name), group_id)'
    || ' WHERE (state = ''active''::text)',
  'browsing in name order has an index');

-- Inactive members are not counted --------------------------------------------------
select tests.make_member() as id \gset q_
insert into groups.memberships (group_id, actor_id) values (:'other_id', actors.actor_of(:'q_id'));
select is(
  pg_temp.as_account(:'n_id', format('select member_count::text from api.get_group(%L)', :'other_id')),
  '2', 'the owner and a new member are counted');
update actors.actors set status = 'inactive' where account_id = :'q_id';
select is(
  array[pg_temp.as_account(:'n_id', format('select member_count::text from api.get_group(%L)', :'other_id')),
        pg_temp.as_account(:'n_id', 'select member_count::text from api.search_groups(''garden'')')],
  array['1', '1'], 'an inactive member is not counted on the card or in search');

-- A deleted group is gone -------------------------------------------------------------
update groups.groups set state = 'deleted' where group_id = :'pub_id';
select is(
  array[groups.can_view(:'n_id', :'pub_id'), groups.can_post(:'n_id', :'pub_id')],
  array[false, false], 'nobody reads or posts in a deleted group, members included');
select is(pg_temp.found(:'n_id', 'reading'), '', 'search does not list a deleted group');
select is(pg_temp.card(:'n_id', :'pub_id'), 'none', 'a deleted group has no card');
select is(pg_temp.join_group(:'n_id', :'pub_id'), 'kv:not_found', 'nor can it be joined');

select * from finish();
rollback;

-- 0168: a group's owner and organizers change or remove its photo, and nobody else does.
begin;
select plan(22);

create function pg_temp.set_photo(account uuid, g uuid, photo uuid default null) returns text
language sql as $$
  select tests.as_account(account, format('select api.set_group_photo(%L, %L)::text', g, photo))
$$;

create function pg_temp.photo(account uuid, purpose text default 'group') returns uuid
language sql as $$
  insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
  select m, account, purpose, case purpose when 'post' then 'posts' else 'media' end,
    account || '/' || m, 1, 1, 1 from gen_random_uuid() m
  returning media_id
$$;

create function pg_temp.photo_of(g uuid) returns uuid
language sql as $$
  select photo_media_id from groups.groups where group_id = g
$$;

create function pg_temp.sees(account uuid, media uuid) returns text
language sql as $$
  select tests.as_account(account, format(
    'select count(*)::text from api.media_view where media_id = %L', media))
$$;

create function pg_temp.events() returns integer
language sql as $$
  select count(*)::integer from kernel.domain_events where event_type = 'group.photo_set'
$$;

-- People: the owner, an organizer, a member, the owner of another group, an outsider, one of
-- the app's admins, a suspended organizer, and an account still in the gate.
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset g_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset z_
select tests.make_member() as id \gset x_
select tests.make_member() as id \gset adm_
select tests.make_member() as id \gset s_
select tests.make_account() as id \gset gate_
insert into identity.roles (account_id, role) values (:'adm_id', 'admin');
insert into moderation.sanctions (account_id, kind, until)
values (:'s_id', 'suspension', now() + interval '3 days');

insert into groups.groups (name, visibility, join_policy)
values ('Quiet Room', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.groups (name, visibility, join_policy)
values ('Other Room', 'public', 'open') returning group_id as id \gset other_
insert into groups.groups (name, visibility, join_policy, state)
values ('Gone Room', 'public', 'open', 'deleted') returning group_id as id \gset gone_
insert into groups.memberships (group_id, actor_id, role) values
  (:'priv_id', actors.actor_of(:'o_id'), 'owner'),
  (:'priv_id', actors.actor_of(:'g_id'), 'organizer'),
  (:'priv_id', actors.actor_of(:'s_id'), 'organizer'),
  (:'priv_id', actors.actor_of(:'m_id'), 'member'),
  (:'other_id', actors.actor_of(:'z_id'), 'owner'),
  (:'gone_id', actors.actor_of(:'o_id'), 'owner');

select pg_temp.photo(:'o_id') as id \gset first_
select pg_temp.photo(:'g_id') as id \gset second_

-- Allowed -----------------------------------------------------------------------------
select is(pg_temp.set_photo(:'o_id', :'priv_id', :'first_id'), '', 'the owner sets a photo');
select is(pg_temp.photo_of(:'priv_id'), :'first_id'::uuid, 'and the group has it');
select is(pg_temp.sees(:'x_id', :'first_id'), '1', 'every member of the app sees it');
select is(
  (select payload from kernel.domain_events where event_type = 'group.photo_set'
   order by id desc limit 1),
  jsonb_build_object('group_id', :'priv_id'::uuid, 'media_id', :'first_id'::uuid,
                     'by_actor_id', actors.actor_of(:'o_id')),
  'group.photo_set carries ids only');

select is(pg_temp.set_photo(:'g_id', :'priv_id', :'second_id'), '', 'an organizer changes it');
select is(pg_temp.photo_of(:'priv_id'), :'second_id'::uuid, 'to their own upload');
select is(pg_temp.sees(:'x_id', :'first_id') || pg_temp.sees(:'x_id', :'second_id'), '01',
  'the old photo no longer shows, the new one does');
select is(pg_temp.events(), 2, 'each change has one event');

select is(pg_temp.set_photo(:'o_id', :'priv_id', :'second_id'), '',
  'the photo it already has is fine, also when another organizer uploaded it');
select is(pg_temp.events(), 2, 'and changes nothing');

-- The replaced photo is left for media-cleanup once its grace period is over; the one in
-- use is not.
update media.media set created_at = now() - interval '30 days'
where media_id in (:'first_id', :'second_id');
select is(
  array(select media_id from media.orphans(500) where media_id in (:'first_id', :'second_id')),
  array[:'first_id'::uuid], 'cleanup takes the replaced photo only');

-- Refused -----------------------------------------------------------------------------
select is(array[
    pg_temp.set_photo(:'m_id', :'priv_id', pg_temp.photo(:'m_id')),
    pg_temp.set_photo(:'z_id', :'priv_id', pg_temp.photo(:'z_id')),
    pg_temp.set_photo(:'x_id', :'priv_id', pg_temp.photo(:'x_id')),
    pg_temp.set_photo(:'adm_id', :'priv_id', pg_temp.photo(:'adm_id'))],
  array['kv:forbidden', 'kv:forbidden', 'kv:forbidden', 'kv:forbidden'],
  'a member, another group''s owner, an outsider and an app admin may not set it');
select is(array[
    pg_temp.set_photo(:'m_id', :'priv_id'), pg_temp.set_photo(:'x_id', :'priv_id')],
  array['kv:forbidden', 'kv:forbidden'], 'nor remove it');
select is(pg_temp.set_photo(:'s_id', :'priv_id'), 'kv:suspended',
  'a suspended organizer is stopped by admit');
select is(array[
    pg_temp.set_photo(:'o_id', :'gone_id', pg_temp.photo(:'o_id')),
    pg_temp.set_photo(:'o_id', gen_random_uuid())],
  array['kv:forbidden', 'kv:forbidden'], 'nobody organizes a deleted or unknown group');
select is(array[
    pg_temp.set_photo(:'o_id', :'priv_id', gen_random_uuid()),
    pg_temp.set_photo(:'o_id', :'priv_id', pg_temp.photo(:'o_id', 'post')),
    pg_temp.set_photo(:'o_id', :'priv_id', pg_temp.photo(:'x_id'))],
  array['kv:invalid', 'kv:invalid', 'kv:invalid'],
  'a photo that is unknown, not a group photo, or someone else''s is refused');
select is(pg_temp.photo_of(:'priv_id'), :'second_id'::uuid, 'the refused calls changed nothing');
select isnt(pg_temp.set_photo(:'gate_id', :'priv_id'), '',
  'an account still in the gate may not');

-- Removing ----------------------------------------------------------------------------
select is(pg_temp.set_photo(:'g_id', :'priv_id'), '', 'an organizer removes the photo');
select is(pg_temp.photo_of(:'priv_id'), null, 'and the group has none');

-- Grants -----------------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'api.set_group_photo(uuid,uuid)', 'execute')
      and not has_function_privilege('public', 'api.set_group_photo(uuid,uuid)', 'execute'),
  'neither anon nor public may call it');
select ok(not has_function_privilege('authenticated',
    'groups.set_group_photo(uuid,uuid,uuid)', 'execute'),
  'members cannot call the module function');

select * from finish();
rollback;

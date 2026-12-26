-- K56: creating a group. Allowed for an admin; otherwise only with no current
-- sanction, for an owner of an active group or a member with
-- groups.create_min_active_days active days; the creator becomes the owner;
-- name and description pass admit, which also rate-limits.
begin;
select plan(39);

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

-- What can_create_group says: allowed, reason, my active days, days needed.
create function pg_temp.can(account uuid) returns text
language sql as $$
  select pg_temp.as_account(account,
    'select row(allowed, reason, active_days, required_days)::text from api.can_create_group()')
$$;

-- Create a group; the new id, or the error.
create function pg_temp.make(account uuid, name text, description text default null,
                             photo uuid default null, visibility text default 'public',
                             join_policy text default 'open') returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.create_group(%L, %L, %L, %L, %L)',
    name, description, photo, visibility, join_policy))
$$;

create function pg_temp.days(account uuid, n integer) returns void
language sql as $$
  insert into identity.active_days (account_id, day)
  select account, current_date - i from generate_series(0, n - 1) i
$$;

create function pg_temp.photo(account uuid, purpose text) returns uuid
language sql as $$
  insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
  select m, account, purpose, case purpose when 'post' then 'posts' when 'claim' then 'claims' else 'media' end, account || '/' || m, 1, 1, 1 from gen_random_uuid() m
  returning media_id
$$;

-- People: 29 and 30 active days, an admin and an owner with none, a warned
-- member and a suspended one with 30 days each, an account still in the gate,
-- a warned owner and a warned admin with none, an owner of a deleted group only,
-- and a member with 30 days whose warning is older than moderation.low_tier_days.
select tests.make_member() as id \gset d29_
select tests.make_member() as id \gset d30_
select tests.make_member() as id \gset adm_
select tests.make_member() as id \gset own_
select tests.make_member() as id \gset warn_
select tests.make_member() as id \gset susp_
select tests.make_account() as id \gset gate_
select tests.make_member() as id \gset wown_
select tests.make_member() as id \gset wadm_
select tests.make_member() as id \gset down_
select tests.make_member() as id \gset oldw_
select pg_temp.days(:'oldw_id', 30);
select pg_temp.days(:'d29_id', 29);
select pg_temp.days(:'d30_id', 30);
select pg_temp.days(:'warn_id', 30);
select pg_temp.days(:'susp_id', 30);
insert into identity.roles (account_id, role) values (:'adm_id', 'admin'), (:'wadm_id', 'admin');
insert into groups.groups (name, visibility, join_policy)
values ('Old Porch', 'public', 'open') returning group_id as id \gset old_
insert into groups.memberships (group_id, actor_id, role)
values (:'old_id', actors.actor_of(:'own_id'), 'owner');
insert into groups.groups (name, visibility, join_policy)
values ('Warm Porch', 'public', 'open') returning group_id as id \gset warm_
insert into groups.groups (name, visibility, join_policy, state)
values ('Gone Porch', 'public', 'open', 'deleted') returning group_id as id \gset gone_
insert into groups.memberships (group_id, actor_id, role)
values (:'warm_id', actors.actor_of(:'wown_id'), 'owner'),
       (:'gone_id', actors.actor_of(:'down_id'), 'owner');
insert into moderation.sanctions (account_id, kind)
values (:'warn_id', 'warning'), (:'wown_id', 'warning'), (:'wadm_id', 'warning');
insert into moderation.sanctions (account_id, kind, created_at)
values (:'oldw_id', 'warning',
        now() - make_interval(days => kernel.config_int('moderation.low_tier_days', 30) + 1));
insert into moderation.sanctions (account_id, kind, until)
values (:'susp_id', 'suspension', now() + interval '3 days');

-- Eligibility -----------------------------------------------------------------------
select is(pg_temp.can(:'d29_id'), '(f,too_few_active_days,29,30)',
  '29 active days: refused, with the reason and the days so far');
select is(pg_temp.make(:'d29_id', 'Fiddle Circle'), 'kv:too_few_active_days',
  'and creating is refused with the same reason');
select is(pg_temp.can(:'d30_id'), '(t,,30,30)', '30 active days: allowed');
select is(pg_temp.can(:'adm_id'), '(t,,0,30)', 'an admin is allowed with no active days');
select is(pg_temp.can(:'own_id'), '(t,,0,30)', 'an owner of a group is allowed with none');
select is(pg_temp.can(:'warn_id'), '(f,sanctioned,30,30)',
  'a member with a recent warning is refused, whatever their days');
select is(pg_temp.make(:'warn_id', 'Fiddle Circle'), 'kv:sanctioned',
  'and cannot create');
select is(pg_temp.can(:'susp_id'), '(f,sanctioned,30,30)', 'a suspended member is refused');
select is(pg_temp.make(:'susp_id', 'Fiddle Circle'), 'kv:suspended',
  'and admit stops their create first');
select is(pg_temp.can(:'wown_id'), '(f,sanctioned,0,30)',
  'an owner of a group with a recent warning is refused: owning is no exemption');
select is(pg_temp.make(:'wown_id', 'Fiddle Circle'), 'kv:sanctioned', 'and cannot create');
select is(pg_temp.can(:'wadm_id'), '(t,,0,30)', 'an admin with a recent warning is allowed');
select is(pg_temp.can(:'down_id'), '(f,too_few_active_days,0,30)',
  'owning only a deleted group is no exemption');
select is(pg_temp.can(:'oldw_id'), '(t,,30,30)',
  'a warning older than moderation.low_tier_days no longer refuses');
update kernel.config set value = '29' where key = 'groups.create_min_active_days';
select is(pg_temp.can(:'d29_id'), '(t,,29,29)', 'the threshold is read from kernel.config');
update kernel.config set value = '30' where key = 'groups.create_min_active_days';

-- Creating ------------------------------------------------------------------------
select pg_temp.photo(:'d30_id', 'group') as id \gset gp_
select pg_temp.make(:'d30_id', '  Fiddle Circle  ', 'Tunes on Fridays.', :'gp_id', 'private',
  'approval') as id \gset new_
select is(
  (select row(name, description, photo_media_id = :'gp_id', visibility, join_policy, state)::text
   from groups.groups where group_id = :'new_id'::uuid),
  '("Fiddle Circle","Tunes on Fridays.",t,private,approval,active)',
  'the group is stored with a trimmed name, its photo and its settings');
select is(
  (select string_agg(role || ':' || (actor_id = actors.actor_of(:'d30_id'))::text, ',')
   from groups.memberships where group_id = :'new_id'::uuid),
  'owner:true', 'the creator''s actor is its one member, the owner');
select is(pg_temp.as_account(:'d30_id', format(
    'select row(member_count, my_role, may_leave)::text from api.group_view(%L)', :'new_id')),
  '(1,owner,f)', 'the group page counts one member and shows me as owner');
select is(
  (select payload from kernel.domain_events where event_type = 'group.created'
   order by id desc limit 1),
  jsonb_build_object('group_id', :'new_id'::uuid, 'actor_id', actors.actor_of(:'d30_id')),
  'group.created carries the group and the owner''s actor, no text');
select pg_temp.make(:'adm_id', 'Admin Room', '   ') as id \gset adm_room_
select is((select coalesce(description, 'none') from groups.groups
           where group_id = :'adm_room_id'::uuid), 'none',
  'an admin creates; a blank description is stored as none');
select isnt(pg_temp.make(:'own_id', 'Second Porch'), 'kv:too_few_active_days',
  'an owner creates another group');
select is((select count(*)::integer from groups.memberships m
           join groups.groups g using (group_id)
           where g.name = 'Second Porch' and m.role = 'owner'), 1,
  'and owns it');

-- Fields and photo ------------------------------------------------------------------
select is(array[
    pg_temp.make(:'d30_id', '   '),
    pg_temp.make(:'d30_id', E'\t\n \r\n'),
    pg_temp.make(:'d30_id', repeat('a', 81)),
    pg_temp.make(:'d30_id', 'Ok', repeat('a', 1001)),
    pg_temp.make(:'d30_id', 'Ok', null, null, 'secret'),
    pg_temp.make(:'d30_id', 'Ok', null, null, 'public', 'invite')],
  array['kv:invalid', 'kv:invalid', 'kv:invalid', 'kv:invalid', 'kv:invalid', 'kv:invalid'],
  'a blank, whitespace-only or long name, a long description and unknown settings are refused');
select is(array[
    pg_temp.make(:'d30_id', 'Ok', null, gen_random_uuid()),
    pg_temp.make(:'d30_id', 'Ok', null, pg_temp.photo(:'d30_id', 'post')),
    pg_temp.make(:'d30_id', 'Ok', null, pg_temp.photo(:'d29_id', 'group'))],
  array['kv:invalid', 'kv:invalid', 'kv:invalid'],
  'a photo that is unknown, not a group photo, or someone else''s is refused');
select is((select count(*)::integer from groups.groups where name = 'Ok'), 0,
  'none of the refused groups was made');

-- admit ---------------------------------------------------------------------------
insert into moderation.word_filter (term, list) values ('badword', 'block'), ('iffy', 'hold');
select is(array[
    pg_temp.make(:'d30_id', 'The badword club'),
    pg_temp.make(:'d30_id', 'Fine name', 'A badword here')],
  array['kv:blocked_term', 'kv:blocked_term'],
  'a blocked term in the name or the description is refused');
select is((select count(*)::integer from groups.groups where name in ('The badword club', 'Fine name')),
  0, 'and nothing is made');
select pg_temp.make(:'d30_id', 'Iffy talk') as id \gset iffy_
select ok(exists (select from groups.groups where group_id::text = :'iffy_id'
                  and name = 'Iffy talk'),
  'a held term in the name saves, as a profile does: groups have no review queue yet');
select pg_temp.make(:'d30_id', 'Quiet talk', 'Somewhat iffy') as id \gset quiet_
select ok(exists (select from groups.groups where group_id::text = :'quiet_id'
                  and description = 'Somewhat iffy'),
  'and a held term in the description saves too');

-- Rate limit ----------------------------------------------------------------------
update kernel.config set value = '{"count": 0, "period_seconds": 86400}'
where key in ('moderation.limit_group_new', 'moderation.limit_group_standard');
select is(pg_temp.make(:'d30_id', 'One Too Many'), 'kv:rate_limited',
  'creating past the group rate limit is refused');
update kernel.config set value = '{"count": 5, "period_seconds": 86400}'
where key = 'moderation.limit_group_new';
update kernel.config set value = '{"count": 10, "period_seconds": 86400}'
where key = 'moderation.limit_group_standard';

-- Who may call ----------------------------------------------------------------------
select is(pg_temp.make(:'gate_id', 'Gate Club') || '|' ||
  pg_temp.as_account(:'gate_id', 'select allowed::text from api.can_create_group()'),
  'kv:not_active|kv:not_active', 'an account still in the gate is refused by both');
select is(pg_temp.as_account(:'d30_id', format(
    'select groups.create_group(%L, ''X'', null, null, ''public'', ''open'')', :'d30_id')),
  'permission denied for function create_group', 'members cannot call the module function');
select is(pg_temp.as_account(:'d30_id', format(
    'select allowed::text from groups.can_create_group(%L)', :'d30_id')),
  'permission denied for function can_create_group', 'nor the eligibility check directly');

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
select is(pg_temp.as_nobody('select api.create_group(''X'', null, null, ''public'', ''open'')')
  || '|' || pg_temp.as_nobody('select allowed::text from api.can_create_group()'),
  'kv:unauthenticated|kv:unauthenticated', 'a caller with no account is refused by both');
select ok(not has_function_privilege('anon',
  'api.create_group(text,text,uuid,text,text,uuid)', 'execute'), 'anon may not create a group');
select ok(not has_function_privilege('anon', 'api.can_create_group()', 'execute'),
  'anon may not ask whether it may');
select ok(not has_function_privilege('public',
  'api.create_group(text,text,uuid,text,text,uuid)', 'execute'), 'public may not create a group');
select ok(exists (select from kernel.write_rpcs
                  where object = 'api.create_group(text,text,uuid,text,text,uuid)'),
  'create_group is registered as a write');
select ok(exists (select from kernel.config where key = 'groups.create_min_active_days'
                  and value = '30'::jsonb), 'the threshold defaults to 30 days');

select * from finish();
rollback;

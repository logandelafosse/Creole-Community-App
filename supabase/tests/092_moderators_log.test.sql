-- K91: naming and removing moderators and admins (api.set_role), the staff
-- list and member search (api.list_staff), and the action log
-- (api.list_actions) with its filters and pages.
begin;
select plan(55);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.set_role(account uuid, target uuid, role text, granted boolean)
returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select api.set_role(%L, %L, %L)::text', target, role, granted)) $$;
-- The action ids on one page of the log, newest first, then the page's cursor.
create function pg_temp.log(account uuid, filter jsonb, cursor text default null)
returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(string_agg(action_id::text, '' '' order by action_id desc), '''')
            || '' | '' || coalesce(max(next_cursor), ''-'')
     from api.list_actions(%L, %L)', filter, cursor)) $$;
create function pg_temp.roles(account uuid) returns text language sql as $$
  select coalesce(string_agg(role, ',' order by role), '') from identity.roles
  where account_id = account $$;

-- People: the one admin ad, a second admin-to-be ad2, a moderator m, members
-- x, y and z, and an account still at the gate.
select tests.make_member() as id \gset ad_
insert into identity.roles (account_id, role) values (:'ad_id', 'admin');
select tests.make_member() as id \gset ad2_
select tests.make_member() as id \gset m_
insert into identity.roles (account_id, role) values (:'m_id', 'moderator');
select tests.make_member() as id \gset x_
select tests.make_member() as id \gset y_
select tests.make_member() as id \gset z_
select tests.make_account() as id \gset gate_
update actors.member_profiles set display_name = 'Zydeco Yvette'
where actor_id = actors.actor_of(:'y_id');
update actors.member_profiles set display_name = 'Admin Ada'
where actor_id = actors.actor_of(:'ad_id');
update actors.member_profiles set display_name = 'Mod Mo'
where actor_id = actors.actor_of(:'m_id');
update actors.member_profiles set display_name = 'Zed Zed'
where actor_id = actors.actor_of(:'z_id');

-- Only an admin changes roles ------------------------------------------------------------

select is(pg_temp.set_role(:'x_id', :'y_id', 'moderator', true), 'kv:forbidden',
  'a member cannot name a moderator');
select is(pg_temp.set_role(:'m_id', :'y_id', 'moderator', true), 'kv:forbidden',
  'a moderator cannot name a moderator');
select is(pg_temp.set_role(:'m_id', :'m_id', 'admin', true), 'kv:forbidden',
  'a moderator cannot make themselves an admin');
select ok(not has_function_privilege('anon', 'api.set_role(uuid,text,boolean)', 'execute'),
  'a visitor cannot call set_role');
select is(pg_temp.roles(:'y_id'), '', 'no refused call changed a role');

select is(pg_temp.set_role(:'ad_id', :'y_id', 'moderator', true), 'true',
  'an admin names a moderator');
select is(pg_temp.roles(:'y_id'), 'moderator', 'the member is a moderator');
select is(
  (select row(a.actor_account_id, a.scope_kind, a.scope_id, a.action, a.subject_type, a.subject_id,
              a.subject_account_id)::text
   from moderation.actions a order by a.action_id desc limit 1),
  row(:'ad_id'::uuid, 'global', null::uuid, 'grant_moderator', 'profile',
      actors.actor_of(:'y_id'), :'y_id'::uuid)::text,
  'the change is in the moderation log, about the member''s profile');
select is(
  (select payload - 'action_id' from kernel.domain_events
   where event_type = 'role.changed' order by id desc limit 1),
  jsonb_build_object('account_id', :'y_id'::uuid, 'role', 'moderator', 'granted', true),
  'role.changed is emitted with ids and codes only');
select is(
  (select (payload ->> 'action_id')::bigint from kernel.domain_events
   where event_type = 'role.changed' order by id desc limit 1),
  (select max(action_id) from moderation.actions), 'the event names the log row');
select is(pg_temp.set_role(:'ad_id', :'y_id', 'moderator', true), 'false',
  'naming a moderator twice changes nothing');
select is((select count(*)::integer from moderation.actions where action = 'grant_moderator'), 1,
  'and logs nothing more');

select is(pg_temp.set_role(:'ad_id', :'y_id', 'owner', true), 'kv:invalid', 'unknown role refused');
select is(pg_temp.set_role(:'ad_id', :'y_id', 'moderator', null), 'kv:invalid',
  'a missing granted flag is refused');
select is(pg_temp.set_role(:'ad_id', :'gate_id', 'moderator', true), 'kv:invalid',
  'an account still at the gate cannot be named');
select is(pg_temp.set_role(:'ad_id', gen_random_uuid(), 'moderator', true), 'kv:not_found',
  'an unknown account cannot be named');

-- The last admin ----------------------------------------------------------------------------

select is(pg_temp.set_role(:'ad_id', :'ad_id', 'admin', false), 'kv:last_admin',
  'the last admin cannot remove their own admin role');
select is(pg_temp.roles(:'ad_id'), 'admin', 'and stays an admin');
select is(pg_temp.set_role(:'ad_id', :'ad2_id', 'admin', true), 'true', 'an admin names an admin');
select is(pg_temp.set_role(:'ad2_id', :'ad_id', 'admin', false), 'true',
  'an admin removes the only other admin, and is still one');
select is(pg_temp.roles(:'ad_id'), '', 'the other admin has no role left');
select is(pg_temp.set_role(:'ad2_id', :'ad2_id', 'admin', false), 'kv:last_admin',
  'now the remaining admin cannot step down');
select is(pg_temp.set_role(:'ad_id', :'z_id', 'moderator', true), 'kv:forbidden',
  'a former admin changes no roles');
select is(pg_temp.set_role(:'ad2_id', :'ad_id', 'admin', true), 'true', 'admins can be named again');
select is(pg_temp.set_role(:'ad_id', :'ad_id', 'admin', false), 'true',
  'with another admin left, an admin may step down');
select is(pg_temp.set_role(:'ad2_id', :'ad_id', 'admin', true), 'true', 'ad is an admin again');
select is(pg_temp.set_role(:'ad2_id', :'y_id', 'moderator', false), 'true',
  'an admin removes a moderator');
select is(pg_temp.roles(:'y_id'), '', 'the member is no longer a moderator');

insert into moderation.sanctions (account_id, kind, until)
values (:'ad2_id', 'suspension', now() + interval '1 day');
select is(pg_temp.set_role(:'ad2_id', :'z_id', 'moderator', true), 'kv:suspended',
  'set_role passes moderation.admit first: a suspended admin is refused');
delete from moderation.sanctions where account_id = :'ad2_id';

-- Staff and member search ------------------------------------------------------------------

select is(pg_temp.as_account(:'m_id', 'select count(*)::text from api.list_staff()'),
  'kv:forbidden', 'a moderator cannot list the staff');
select is(
  pg_temp.as_account(:'ad_id', format($$
    select string_agg(name || ':' || array_to_string(roles, '+'), ' ' order by account_id)
    from api.list_staff() where account_id in (%L, %L)$$, :'ad_id', :'m_id')),
  (select string_agg(v, ' ' order by k) from (values
     (:'ad_id'::uuid, 'Admin Ada:admin'), (:'m_id'::uuid, 'Mod Mo:moderator')) t (k, v)),
  'an admin lists admins and moderators with their roles');
select is(
  pg_temp.as_account(:'ad_id', $$select string_agg(name, ' ') from api.list_staff('zydeco')$$),
  'Zydeco Yvette', 'an admin finds a member by name');
select is(
  pg_temp.as_account(:'ad_id', $$select count(*)::text from api.list_staff('ZYDÉCO')$$), '1',
  'the search ignores case and accents');

-- The search finds active members only: one Bayou of each other state is left out.
select tests.make_member() as id \gset b_on_
select tests.make_member() as id \gset b_susp_
select tests.make_member() as id \gset b_gate_
select tests.make_member() as id \gset b_del_
update actors.member_profiles m set display_name = 'Bayou ' || t.name
from (values (:'b_on_id'::uuid, 'Active'), (:'b_susp_id'::uuid, 'Suspended'),
             (:'b_gate_id'::uuid, 'Gate'), (:'b_del_id'::uuid, 'Leaving')) t (id, name)
where m.actor_id = actors.actor_of(t.id);
select identity.advance(:'b_susp_id', 'suspend');
select identity.advance(:'b_del_id', 'request_deletion');
select set_config('identity.advancing', 'on', true);
update identity.accounts set access_state = 'pending_rules' where account_id = :'b_gate_id';
select set_config('identity.advancing', '', true);
create function pg_temp.bayou(admin uuid, who text) returns text language sql as $$
  select pg_temp.as_account(admin, format(
    'select count(*)::text from api.list_staff(''bayou'') where name = %L', 'Bayou ' || who)) $$;
select is(pg_temp.bayou(:'ad_id', 'Active'), '1', 'the search finds an active member');
select is(pg_temp.bayou(:'ad_id', 'Suspended'), '0', 'the search leaves out a suspended member');
select is(pg_temp.bayou(:'ad_id', 'Gate'), '0', 'the search leaves out a member back at the gate');
select is(pg_temp.bayou(:'ad_id', 'Leaving'), '0', 'the search leaves out a member whose deletion is pending');

select identity.advance(:'ad2_id', 'suspend');
select is(pg_temp.as_account(:'ad2_id', 'select count(*)::text from api.list_staff()'),
  'kv:not_active', 'a suspended admin cannot list the staff');
select identity.advance(:'ad2_id', 'reinstate');

-- The action log --------------------------------------------------------------------------------

insert into groups.groups (name, visibility, join_policy)
values ('Porch', 'public', 'open') returning group_id as id \gset g_
select count(moderation.log_action(:'m_id', 'global', null, 'hide', 'profile',
  actors.actor_of(:'x_id'), 'note ' || i)) as logged from generate_series(1, 25) i \gset
select moderation.log_action(:'m_id', 'group', :'g_id', 'hide', 'profile', actors.actor_of(:'z_id'),
  'porch note') as id \gset grp_
select max(action_id) as id from moderation.actions \gset newest_

select is(pg_temp.log(:'m_id', '{}'), 'kv:forbidden', 'a moderator cannot read the log');
select is(pg_temp.log(:'x_id', '{}'), 'kv:forbidden', 'nor can a member');
select is(split_part(pg_temp.log(:'ad_id', '{}'), ' ', 1), :'newest_id',
  'the log starts with the newest action');
select is(
  pg_temp.log(:'ad_id', '{}', split_part(pg_temp.log(:'ad_id', '{}'), ' | ', 2)),
  (select string_agg(action_id::text, ' ' order by action_id desc) || ' | -' from (
     select action_id from moderation.actions order by action_id desc offset 30) p),
  'the second page holds the rest, with no cursor after it');
select is(array_length(string_to_array(split_part(pg_temp.log(:'ad_id', '{}'), ' | ', 1), ' '), 1),
  30, 'a page holds 30 actions');
select is(pg_temp.log(:'ad_id', '{"scope_kind": "group"}'), :'grp_id' || ' | -',
  'filtered by scope');
select is(
  pg_temp.log(:'ad_id', jsonb_build_object('by_account', :'ad_id'::uuid, 'subject_account', :'y_id'::uuid)),
  (select string_agg(action_id::text, ' ' order by action_id desc) from moderation.actions
   where actor_account_id = :'ad_id' and subject_account_id = :'y_id') || ' | -',
  'filtered by moderator and by the account the action is about');
select is(
  pg_temp.as_account(:'ad_id', format($$
    select note || '/' || by_name || '/' || subject_name
    from api.list_actions(%L) limit 1$$, jsonb_build_object('subject_account', :'z_id'::uuid))),
  'porch note/Mod Mo/Zed Zed',
  'each action shows its note, who took it and whom it was about');
select is(pg_temp.log(:'ad_id', jsonb_build_object('scope_id', :'g_id'::uuid)), :'grp_id' || ' | -',
  'filtered by scope id');
select is(pg_temp.log(:'ad_id', '{"by_account": "x"}'), 'kv:invalid', 'a filter id that is not a uuid is refused');
select is(pg_temp.log(:'ad_id', '{"colour": "red"}'), 'kv:invalid', 'unknown filters are refused');
select is(pg_temp.log(:'ad_id', '{}', 'not-a-cursor'), 'kv:invalid', 'a bad cursor is refused');

-- The log stays append-only, and keeps its rows when an account goes.
select throws_ok($$update moderation.actions set note = 'changed'$$, 'kv:append_only',
  'the log is still append-only');
select max(action_id) as id from moderation.actions where subject_account_id = :'y_id' \gset about_y_
select throws_ok(format('update moderation.actions set subject_account_id = %L where action_id = %s',
  :'x_id', :'about_y_id'), 'kv:append_only', 'an action cannot be pointed at another account');
select throws_ok(format(
  'update moderation.actions set subject_account_id = null, note = ''changed'' where action_id = %s',
  :'about_y_id'), 'kv:append_only', 'clearing the account cannot change the note too');
delete from auth.users where id = :'z_id';
select is((select subject_account_id from moderation.actions where action_id = :'grp_id'), null,
  'when the account goes, the row stays without its id');
select throws_ok(format('update moderation.actions set subject_account_id = %L where action_id = %s',
  :'x_id', :'grp_id'), 'kv:append_only', 'an action about no account cannot be pointed at one');

select * from finish();
rollback;

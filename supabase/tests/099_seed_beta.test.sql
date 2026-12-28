-- K99: what a fresh database holds on day one (0061), the sign-up path a new
-- member walks on it, and the owner's bootstrap: the first admin by sign-in
-- email, the seeded groups' owner, and a batch of invite codes stored only as
-- hashes. Content names are data; nothing here is French or Kouri-Vini text.
begin;
select plan(63);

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

-- As the database owner, the role the bootstrap script connects as.
create function pg_temp.as_owner(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  execute sql into result;
  return coalesce(result, '');
exception when others then
  return sqlerrm;
end $$;

create function pg_temp.as_service(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

create function pg_temp.page(name text) returns uuid
language sql as $$
  select p.actor_id from actors.pages p where p.name = page.name
$$;

create function pg_temp.grp(name text) returns uuid
language sql as $$
  select g.group_id from groups.groups g where g.name = grp.name and g.state = 'active'
$$;

create function pg_temp.events(kind text) returns integer
language sql as $$
  select count(*)::integer from kernel.domain_events where event_type = kind
$$;

-- Day-one data -------------------------------------------------------------------------

select is((select string_agg(name || ':' || n, ',' order by name)
           from (select p.name, count(*) as n from actors.pages p
                 where p.name in ('Jou Jòrdi', 'Nouzòt', 'Chinbo') group by p.name) c),
  'Chinbo:1,Jou Jòrdi:1,Nouzòt:1', 'the Jou Jòrdi, Nouzòt and Chinbo pages exist once each');
select is((select row(a.kind, a.status, p.claimed, p.description, p.organization_type)::text
           from actors.pages p join actors.actors a using (actor_id) where p.name = 'Chinbo'),
  '(page,active,f,,other)', 'Chinbo is an active, unclaimed page of type other, with no description');
select is((select string_agg(name || ':' || visibility || ':' || join_policy || ':'
                             || coalesce(description, ''), ',' order by name)
           from groups.groups where state = 'active'),
  'Louisiana History:public:open:,Music:public:open:',
  'the Music and Louisiana History groups are public, open and have no description');
select is((select count(*)::integer from groups.memberships m
           where m.group_id in (pg_temp.grp('Music'), pg_temp.grp('Louisiana History'))), 0,
  'the seeded groups have no members until the bootstrap names an owner');

select is(
  (select string_agg(s.kind || ':' || coalesce(p.name, g.name), ',' order by s.sort)
   from feed.feed_suggestions s
   left join actors.pages p on s.kind = 'actor' and p.actor_id = s.ref_id
   left join groups.groups g on s.kind = 'group' and g.group_id = s.ref_id),
  'actor:Jou Jòrdi,actor:Chinbo,group:Music,group:Louisiana History',
  'the suggestion list is Jou Jòrdi, Chinbo, Music, Louisiana History, in that order');
select ok(not exists (select from feed.feed_suggestions s where s.ref_id = pg_temp.page('Nouzòt')),
  'the Nouzòt page is not suggested');

select ok(exists (select from moderation.word_filter w where w.list = 'hold'),
  'the starter word filter holds terms for review');
select is((select count(*)::integer from moderation.word_filter w where w.list = 'block'), 0,
  'the starter word filter blocks nothing');
select is((select row(r.body_fr, r.body_lou)::text from identity.rules_versions r
           where r.version = 1), '(,)',
  'rules version 1 is English only');
select ok(length(btrim((select body_en from identity.rules_versions where version = 1))) > 0,
  'rules version 1 has an English body');
select is(identity.config_text('identity.signup_mode', null), 'invite_only',
  'sign-up starts invite only');
select is((select string_agg(code, ',' order by code) from moderation.reason_codes
           where code in ('blocked_term', 'held_term', 'rate_limited')),
  'blocked_term,held_term,rate_limited', 'the reason codes are seeded');
select ok((select count(*) from actors.organization_types) >= 10,
  'the organization types are seeded');
select ok((select count(*) from notifications.notification_types) >= 9,
  'the notification types are seeded');
select is((select config -> 'announce' from sources.sources where source_key = 'nouzot'),
  'false'::jsonb, 'the first Nouzòt import announces nothing');

-- A new member on a fresh database -------------------------------------------------------

insert into identity.invite_codes (code_hash, max_uses)
values (identity.invite_hash('K99-PATH'), 1);
select tests.make_account('k99-new@example.test') as id \gset new_

select is(pg_temp.as_account(:'new_id', 'select api.submit_age_check(1990, 4)'),
  'pending_invite', 'a new adult reaches the invite step');
select is(pg_temp.as_account(:'new_id',
    $q$select (api.redeem_invite('K99-PATH')).state$q$),
  'pending_rules', 'an invite code opens the rules step');
select is(pg_temp.as_account(:'new_id',
    $q$select api.accept_rules((select version from api.get_rules('en')))$q$),
  'active', 'accepting the current rules makes the account active');
select is(pg_temp.as_account(:'new_id',
    $q$select api.update_my_profile('{"display_name": "Tester"}')::text$q$),
  '', 'the profile step takes a name');
select is(pg_temp.as_account(:'new_id', $q$select api.suggestions_due()::text$q$), 'true',
  'the suggestions step is due');
select is(pg_temp.as_account(:'new_id',
    $q$select string_agg(kind || ':' || name, ',' order by sort) from api.get_suggestions()$q$),
  'actor:Jou Jòrdi,actor:Chinbo,group:Music,group:Louisiana History',
  'the new member sees the seeded suggestions');
select is(pg_temp.as_account(:'new_id', $q$select api.finish_suggestions()::text$q$), '',
  'Skip finishes the suggestions step');
select is(pg_temp.as_account(:'new_id', $q$select api.suggestions_due()::text$q$), 'false',
  'the step is done');

-- Bootstrap: invite codes ------------------------------------------------------------

select is(pg_temp.as_account(:'new_id', 'select identity.bootstrap_invite_codes(1)::text'),
  'permission denied for function bootstrap_invite_codes', 'members cannot make bootstrap codes');
select is(pg_temp.as_service('select identity.bootstrap_invite_codes(1)::text'),
  'permission denied for function bootstrap_invite_codes',
  'nor can the service role: only the database owner runs the bootstrap');
select is(pg_temp.as_owner('select identity.bootstrap_invite_codes(0)::text'), 'kv:invalid',
  'a batch needs at least one code');
select is(pg_temp.as_owner('select identity.bootstrap_invite_codes(501)::text'), 'kv:invalid',
  'a batch has at most 500 codes');
select is(pg_temp.as_owner('select identity.bootstrap_invite_codes(2, 0)::text'), 'kv:invalid',
  'a code is good for at least one use');
select is(pg_temp.as_owner('select identity.bootstrap_invite_codes(2, 10001)::text'), 'kv:invalid',
  'a code is good for at most 10000 uses');
select is(pg_temp.as_owner('select identity.bootstrap_invite_codes(null)::text'), 'kv:invalid',
  'a batch needs a count');
select is(pg_temp.as_owner('select identity.bootstrap_invite_codes(2, null)::text'), 'kv:invalid',
  'a batch needs a number of uses');

select (select count(*) from identity.invite_codes) as n \gset before_
select pg_temp.as_owner('select identity.bootstrap_invite_codes(3, 5)::text') as codes \gset

select is((select count(*)::integer from unnest(:'codes'::text[]) c
           where c ~ '^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$'), 3,
  'three codes of two groups of five, without 0, O, 1 or I');
select is((select count(*)::integer from identity.invite_codes), :before_n + 3,
  'three rows are added');
select is((select count(*)::integer from identity.invite_codes i
           where i.code_hash in (select identity.invite_hash(c) from unnest(:'codes'::text[]) c)
             and i.max_uses = 5 and i.created_by is null and i.uses = 0), 3,
  'each row holds the hash of a printed code, with the uses asked for');
select ok(not exists (select from identity.invite_codes i, unnest(:'codes'::text[]) c
                      where i.code_hash ilike '%' || replace(c, '-', '') || '%'),
  'no row holds a plain code');
select is((select payload from kernel.domain_events
           where event_type = 'invite_codes.created' order by id desc limit 1),
  '{"count": 3, "max_uses": 5, "created_by": null, "expires_at": null}'::jsonb,
  'the batch emits invite_codes.created with counts only');

-- Bootstrap: the first admin -----------------------------------------------------------

select tests.make_account('k99-logan@example.test') as id \gset logan_

select is(pg_temp.as_account(:'new_id',
    $q$select moderation.bootstrap_admin('k99-logan@example.test')::text$q$),
  'permission denied for function bootstrap_admin', 'members cannot grant the first admin');
select is(pg_temp.as_service($q$select moderation.bootstrap_admin('k99-logan@example.test')::text$q$),
  'permission denied for function bootstrap_admin', 'nor can the service role');
select is(pg_temp.as_owner($q$select moderation.bootstrap_admin('nobody@example.test')::text$q$),
  'kv:not_found', 'an email with no account is refused');
select is(pg_temp.as_owner($q$select moderation.bootstrap_admin('k99-logan@example.test')::text$q$),
  'kv:not_active', 'an account still at the gate is refused');

-- Finish the gate for that account.
select is(identity.advance(:'logan_id', 'age_adult'), 'pending_invite', 'age step done');
select is(identity.advance(:'logan_id', 'invite_redeemed'), 'pending_rules', 'invite step done');
insert into identity.rules_acceptances (account_id, version)
values (:'logan_id', identity.current_rules_version());
select is(identity.advance(:'logan_id', 'rules_accepted'), 'active', 'the account is active');

select is(pg_temp.as_owner($q$select moderation.bootstrap_admin(' K99-Logan@Example.test ')::text$q$),
  :'logan_id', 'the account with that sign-in email (any case) becomes admin');
select ok(identity.has_role(:'logan_id', 'admin'), 'it holds the admin role');
select is((select count(*)::integer from moderation.actions
           where action = 'grant_admin' and actor_account_id = :'logan_id'), 1,
  'the grant is in the moderation log');
select is((select payload - 'action_id' from kernel.domain_events
           where event_type = 'role.changed' order by id desc limit 1),
  jsonb_build_object('account_id', :'logan_id'::uuid, 'role', 'admin', 'granted', true),
  'the grant emits role.changed with ids only');
select is((select payload ->> 'action_id' from kernel.domain_events
           where event_type = 'role.changed' order by id desc limit 1),
  (select a.action_id::text from moderation.actions a where a.action = 'grant_admin'),
  'role.changed names the logged action');
select is((select row(a.subject_type, a.subject_id)::text from moderation.actions a
           where a.action = 'grant_admin'),
  row('profile', actors.actor_of(:'logan_id'))::text,
  'the log row is about the new admin''s member actor');
select is(pg_temp.as_owner($q$select moderation.bootstrap_admin('k99-logan@example.test')::text$q$),
  :'logan_id', 'running it again changes nothing');
select is((select count(*)::integer from moderation.actions where action = 'grant_admin'), 1,
  'a second run logs nothing');
select is(pg_temp.as_owner($q$select moderation.bootstrap_admin('k99-new@example.test')::text$q$),
  'kv:admin_exists', 'once there is an admin, later admins go through the admin screen');

-- Bootstrap: the seeded groups' owner --------------------------------------------------

select is(pg_temp.as_account(:'new_id',
    format('select groups.bootstrap_owner(%L)::text', :'logan_id')),
  'permission denied for function bootstrap_owner', 'members cannot take the seeded groups');
select is(pg_temp.as_owner(format('select groups.bootstrap_owner(%L)::text', :'new_id')),
  'kv:forbidden', 'only an admin becomes the seeded groups'' owner');
select pg_temp.grp('Music') as music, pg_temp.grp('Louisiana History') as hist,
       actors.actor_of(:'logan_id') as logan, actors.actor_of(:'new_id') as other \gset g_

-- The admin already belongs to Music; another member owns Louisiana History.
insert into groups.memberships (group_id, actor_id, role) values
  (:'g_music', :'g_logan', 'member'),
  (:'g_hist', :'g_other', 'owner');

update groups.groups set state = 'archived' where group_id = :'g_music';
select is(pg_temp.as_owner(format('select groups.bootstrap_owner(%L)::text', :'logan_id')),
  '0', 'a seeded group that is not active is skipped');
select is((select m.role from groups.memberships m
           where m.group_id = :'g_music' and m.actor_id = :'g_logan'),
  'member', 'the archived group is left as it was');
update groups.groups set state = 'active' where group_id = :'g_music';

select is(pg_temp.as_owner(format('select groups.bootstrap_owner(%L)::text', :'logan_id')),
  '1', 'the admin takes only the active seeded group with no owner');
select is((select string_agg(m.actor_id || ':' || m.role, ',') from groups.memberships m
           where m.group_id = :'g_music'),
  :'g_logan' || ':owner', 'an admin who was already a member becomes the owner, in the same row');
select is((select string_agg(m.actor_id || ':' || m.role, ',') from groups.memberships m
           where m.group_id = :'g_hist'),
  :'g_other' || ':owner', 'a seeded group with another owner keeps that owner');
select is(pg_temp.events('group.owner_changed'), 1, 'the change emits group.owner_changed');
select is(pg_temp.as_owner(format('select groups.bootstrap_owner(%L)::text', :'logan_id')),
  '0', 'running it again changes nothing');

-- Owner only ----------------------------------------------------------------------------

select ok(not exists (
    select from unnest(array[
        'groups.seed_group_ids()', 'identity.bootstrap_invite_codes(integer, integer)',
        'identity.grant_first_admin(text)', 'moderation.bootstrap_admin(text)',
        'groups.bootstrap_owner(uuid)']::regprocedure[]) f (fn)
    where exists (select from unnest(array['anon', 'authenticated', 'service_role']) r (role)
                  where has_function_privilege(r.role, f.fn, 'execute'))
       or exists (select from pg_proc p,
                    aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  where p.oid = f.fn and a.grantee = 0 and a.privilege_type = 'EXECUTE')),
  'no client, Edge Function or public role may run the bootstrap functions');

-- The suggestions seed fills only an empty list -------------------------------------------

-- An admin's list stands; the statement below is 0061's insert, run again.
delete from feed.feed_suggestions;
insert into feed.feed_suggestions (kind, ref_id, sort) values ('group', :'g_hist', 1);
insert into feed.feed_suggestions (kind, ref_id, sort)
select s.kind, s.ref_id, s.sort
from (values
  ('actor', (select p.actor_id from actors.pages p
             where p.source = 'jou_jordi' and p.external_id = 'jou_jordi'), 1),
  ('actor', (select p.actor_id from actors.pages p
             where p.source = 'seed' and p.external_id = 'chinbo'), 2),
  ('group', 'f53d164f-2f50-43b0-8632-d172168a1328'::uuid, 3),
  ('group', 'b82d94bc-0c3d-4e76-bfbc-e7c429486a7e'::uuid, 4)
) s (kind, ref_id, sort)
where s.ref_id is not null and not exists (select from feed.feed_suggestions);
select is((select string_agg(kind || ':' || ref_id, ',') from feed.feed_suggestions),
  'group:' || :'g_hist', 'the seed adds nothing to a list that is not empty');

select * from finish();
rollback;

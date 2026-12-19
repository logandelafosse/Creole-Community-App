-- 0061 day-one data and the owner's bootstrap (K99).
--
-- Hosted projects never run supabase/seed.sql (scripts/db/migrate.mjs applies
-- only migrations), so what dev and prod both need on the first run is here,
-- and every insert is idempotent. Earlier migrations already seed the config
-- keys, rules version 1 (English), the reason codes, the organization types,
-- the notification types and the sign-up mode (invite_only, 0004); this one
-- fills the gaps:
--
-- * the config row 'sources.subscribe_url' (read by api.get_subscribe_url, it
--   had no row), as a JSON null, so the link stays off until decision K74;
-- * the Chinbo page, beside Jou Jòrdi's (0042) and Nouzòt's (0045);
-- * the groups Music and Louisiana History, with fixed ids so the bootstrap
--   finds them;
-- * the suggestion list (US-08): Jou Jòrdi, Chinbo, Music, Louisiana History.
--   Louisiana Languages is left out until decision K60 says whether it is a
--   page or a group. Nouzòt's page is not suggested (K59);
-- * a starter word filter: a few English spam phrases on the hold list (held
--   for review, never blocked). The block list starts empty.
--
-- Pages and groups made here have no owner. The pages stay unclaimed, as
-- Jou Jòrdi's and Nouzòt's are: an organization claims its page (K81). The
-- groups get their owner from the bootstrap below, once Logan's account exists.
--
-- Bootstrap (database owner only; scripts/db/bootstrap.mjs runs these, see
-- docs/agents/session-facts.md). Logan's account and invite codes can't be in
-- a migration: there is no account id yet, and codes are secrets.
-- * identity.bootstrap_invite_codes(count, max_uses) makes a batch of codes,
--   keeps only their hashes and returns the codes once.
-- * moderation.bootstrap_admin(email) makes the active account that signs in
--   with that email the first admin. Refused once another account is admin:
--   later admins are named on the admin screen, which logs them.
-- * groups.bootstrap_owner(account) makes that admin the owner of the seeded
--   groups that have no owner.
--
-- Placeholders for Logan ------------------------------------------------------------------
-- Each is a placeholder until Logan records the value. Config values change
-- without a release: update kernel.config set value = ... where key = ...
--
-- Decision K40 ([N] values; seeded by the migration named):
--   content.max_photos = 4 (0019)
--   messaging.group_chat_max = 10 (0039)
--   moderation.limit_<action>_<tier> = counts per period (0015, 0018, 0020, 0022,
--     0032, 0049)
--   moderation.new_account_days = 7, moderation.low_tier_days = 30 (0015)
--   sources.sync_interval_minutes = 30 (0043)
--   events.reminder_lead_minutes = 60 (0051)
-- Other placeholder values (no decision named; seeded by the migration named):
--   content.link_preview_ttl_hours = 168, content.unfurl_timeout_ms = 4000 (0022)
--   messaging.default_policy = everyone (0036)
--   notifications.dedupe_seconds = 600 (0038)
--   notifications.push_max_age_minutes = 60 (0040)
--   events.default_length_minutes = 120 (0046)
--   actors.claim_max_photos = 4 (0049)
--   comment reaction kinds = like, love, laugh, wow, sad (content.reaction_kinds, 0020)
-- Decision K57 (default): groups.create_min_active_days = 30 (0032)
-- Decision K95 (Q2): moderation.evidence_retention_days = 365 (0059)
-- Open point: identity.deletion_grace_days = 14 (seeded in 0004, used by 0058)
-- Decision K51 (feed balance):
--   feed.source_daily_cap = 3 (0028)
-- Decision K74 (sources):
--   sources.subscribe_url = null (no subscribe link; this migration)
--   Jou Jòrdi feed_url = https://example.com/jou-jordi/feed.xml (sources.sources.config, 0043)
--   Jou Jòrdi content_language = lou (sources.sources.config, 0042)
--   Jou Jòrdi events_url = https://example.com/jou-jordi/events.ics and
--     events_time_zone = America/Chicago (sources.sources.config, 0050)
--   Nouzòt export_url = https://example.com/nouzot/export.json (sources.sources.config, 0048)
--   Nouzòt content_language = lou (library.providers, 0045; sources.sources.config, 0048)
-- Decision K60: the Louisiana Languages suggestion is left out (page or group?).
-- Rules version 1: the English body from 0008 is placeholder text; publish the
--   community's rules from the admin screen before anyone joins.
-- Pages: Chinbo's organization type is 'other' (a page needs a type to be
--   in the directory and to be claimed); no page has a description. Chinbo is
--   seeded under page source 'seed'; if Nouzòt's directory lists Chinbo, the
--   import (source 'nouzot') makes a second page. After the dev import, check
--   for a second Chinbo page and which one the suggestion list points to.
-- Groups: Music and Louisiana History are public and open to join, with no
--   description or photo.
-- Word filter: the starter hold terms below; the block list is empty.

-- Config ---------------------------------------------------------------------------------

insert into kernel.config (key, value) values ('sources.subscribe_url', 'null')
on conflict (key) do nothing;

-- Pages ------------------------------------------------------------------------------------

-- Page source 'seed': a page this migration made, found again by its key.
select actors.upsert_organization('seed', 'chinbo', 'Chinbo', organization_type => 'other')
where not exists (select from actors.pages p where p.source = 'seed' and p.external_id = 'chinbo');

-- Groups -----------------------------------------------------------------------------------

insert into groups.groups (group_id, name, visibility, join_policy) values
  ('f53d164f-2f50-43b0-8632-d172168a1328', 'Music', 'public', 'open'),
  ('b82d94bc-0c3d-4e76-bfbc-e7c429486a7e', 'Louisiana History', 'public', 'open')
on conflict (group_id) do nothing;

-- The ids of the groups seeded above.
create function groups.seed_group_ids()
returns uuid[]
language sql
immutable
set search_path = ''
as $$
  select array['f53d164f-2f50-43b0-8632-d172168a1328',
               'b82d94bc-0c3d-4e76-bfbc-e7c429486a7e']::uuid[]
$$;

-- Suggestions ------------------------------------------------------------------------------

-- Only into an empty list, so a list an admin already set stays as it is.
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

-- Word filter ------------------------------------------------------------------------------

insert into moderation.word_filter (term, list) values
  ('crypto giveaway', 'hold'),
  ('free bitcoin', 'hold'),
  ('guaranteed returns', 'hold'),
  ('double your money', 'hold'),
  ('forex signals', 'hold')
on conflict (term) do nothing;

-- Bootstrap: invite codes ---------------------------------------------------------------

-- `count` new codes (1 to 500), each good for `max_uses` sign-ups (1 to
-- 10000), returned once; only their hashes are kept. Same alphabet and shape
-- as api.create_invite_codes: ten characters without 0, O, 1 or I, shown as
-- two groups of five. created_by is null: no admin exists yet.
create function identity.bootstrap_invite_codes(count integer, max_uses integer default 1)
returns text[]
language plpgsql
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  picks constant integer[] := array[0, 1, 2, 3, 4, 5, 10, 11, 12, 13];
  made text[] := '{}';
  bytes bytea;
  plain text;
  i integer;
begin
  if bootstrap_invite_codes.count is null or bootstrap_invite_codes.count not between 1 and 500
     or bootstrap_invite_codes.max_uses is null
     or bootstrap_invite_codes.max_uses not between 1 and 10000 then
    raise exception 'kv:invalid';
  end if;
  while coalesce(array_length(made, 1), 0) < bootstrap_invite_codes.count loop
    -- gen_random_uuid() uses the strong random source; bytes 6 and 8 hold
    -- the version and variant bits, so they are skipped.
    bytes := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    plain := '';
    foreach i in array picks loop
      plain := plain || substr(alphabet, 1 + get_byte(bytes, i) % 32, 1);
    end loop;
    insert into identity.invite_codes (code_hash, max_uses)
    values (identity.invite_hash(plain), bootstrap_invite_codes.max_uses)
    on conflict (code_hash) do nothing;
    if found then
      made := made || (substr(plain, 1, 5) || '-' || substr(plain, 6, 5));
    end if;
  end loop;
  perform kernel.emit('invite_codes.created', jsonb_build_object(
    'count', bootstrap_invite_codes.count, 'max_uses', bootstrap_invite_codes.max_uses,
    'expires_at', null, 'created_by', null));
  return made;
end
$$;

-- Bootstrap: the first admin -------------------------------------------------------------

-- The account that signs in with `email` (trimmed, any case) gets the admin
-- role; returns it and whether the role is new. kv:not_found for no such
-- account (kv:invalid if two match), kv:not_active until it has finished
-- sign-up, kv:admin_exists when another account is already admin.
create function identity.grant_first_admin(email text, out account uuid, out granted boolean)
language plpgsql
set search_path = ''
as $$
declare
  matches uuid[];
  added integer;
begin
  select array_agg(u.id) into matches
  from auth.users u
  where lower(u.email) = lower(btrim(grant_first_admin.email));
  if coalesce(btrim(grant_first_admin.email), '') = '' or matches is null then
    raise exception 'kv:not_found';
  end if;
  if cardinality(matches) > 1 then
    raise exception 'kv:invalid';
  end if;
  account := matches[1];
  if not exists (select from identity.accounts a
                 where a.account_id = account and a.access_state = 'active') then
    raise exception 'kv:not_active';
  end if;
  -- Two first-admin runs at once: the row lock below finds no admin row to
  -- lock while there is none, so both could pass the check. A transaction
  -- advisory lock makes the second run wait and then see the first's admin.
  perform pg_advisory_xact_lock(hashtext('identity.grant_first_admin'));
  -- Same lock as identity.change_role and the purge's last-admin check.
  perform from identity.roles r where r.role = 'admin' order by r.account_id for update;
  if exists (select from identity.roles r where r.role = 'admin' and r.account_id <> account) then
    raise exception 'kv:admin_exists';
  end if;
  insert into identity.roles (account_id, role) values (account, 'admin')
  on conflict do nothing;
  get diagnostics added = row_count;
  granted := added > 0;
end
$$;

-- grant_first_admin, logged and announced like moderation.set_role. The log
-- row names the new admin as the one who acted: nobody else could.
create function moderation.bootstrap_admin(email text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  result record;
  logged bigint;
begin
  select * into result from identity.grant_first_admin(bootstrap_admin.email);
  if result.granted then
    logged := moderation.log_action(result.account, 'global', null, 'grant_admin', 'profile',
      actors.actor_of(result.account), null);
    perform kernel.emit('role.changed', jsonb_build_object(
      'account_id', result.account, 'role', 'admin', 'granted', true, 'action_id', logged));
  end if;
  return result.account;
end
$$;

-- Bootstrap: the seeded groups' owner ----------------------------------------------------

-- Makes the admin `account` the owner of each seeded group that is active and
-- has no owner; returns how many. kv:forbidden for anyone but an admin.
create function groups.bootstrap_owner(account uuid)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(bootstrap_owner.account);
  g uuid;
  done integer := 0;
begin
  if not identity.has_role(bootstrap_owner.account, 'admin') or me is null then
    raise exception 'kv:forbidden';
  end if;
  for g in
    select x.group_id from groups.groups x
    where x.group_id = any (groups.seed_group_ids()) and x.state = 'active'
    order by x.group_id
    for update
  loop
    continue when exists (select from groups.memberships m
                          where m.group_id = g and m.role = 'owner');
    insert into groups.memberships as m (group_id, actor_id, role) values (g, me, 'owner')
    on conflict (group_id, actor_id) do update set role = 'owner';
    perform kernel.emit('group.owner_changed', jsonb_build_object('group_id', g, 'actor_id', me));
    done := done + 1;
  end loop;
  return done;
end
$$;

-- Owner only: the bootstrap script connects as the database owner, as the
-- migration runner does. No client or Edge Function role may call these.
revoke execute on function
  groups.seed_group_ids(), identity.bootstrap_invite_codes(integer, integer),
  identity.grant_first_admin(text), moderation.bootstrap_admin(text),
  groups.bootstrap_owner(uuid)
from public, anon, authenticated, service_role;

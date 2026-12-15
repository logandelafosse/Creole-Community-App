-- K31: community rules. Members read the current version in their language
-- (English when it has no body in that language) and accept it. Acceptance
-- moves an account from pending_rules to active; publishing a new version
-- makes identity.can_participate false again until the member accepts it.
-- Members never write the rules tables directly: they hold select only.

-- Version 1 is a placeholder until the community's own rules are supplied.
-- Publish the real text as version 2 with api.publish_rules.
insert into identity.rules_versions (version, body_en) values (
  1,
  'Placeholder rules for testing. The community''s own rules will replace this text before anyone joins.'
  || E'\n\n1. Be kind and respectful.'
  || E'\n2. No harassment, hate or threats.'
  || E'\n3. Do not share other people''s private information.'
  || E'\n4. Report anything that breaks these rules.'
);

-- Reading ------------------------------------------------------------------------

-- The current rules for the caller, in `lang` when that body exists and in
-- English otherwise. body_lang says which one came back. No row when no
-- version is published. Pending accounts may read the rules; age_ineligible
-- accounts may not.
create function api.get_rules(lang text default 'en')
returns table (version integer, body text, body_lang text, accepted boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  caller uuid := auth.uid();
  caller_state text;
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  select a.access_state into caller_state from identity.accounts a where a.account_id = caller;
  if not found then
    raise exception 'kv:not_found';
  end if;
  if caller_state = 'age_ineligible' then
    raise exception 'kv:forbidden';
  end if;
  if get_rules.lang is null or get_rules.lang not in ('en', 'fr', 'lou') then
    raise exception 'kv:invalid';
  end if;
  return query
    with chosen as (
      select r.version as v,
             case get_rules.lang
               when 'fr' then nullif(btrim(r.body_fr), '')
               when 'lou' then nullif(btrim(r.body_lou), '')
               else r.body_en
             end as localized,
             r.body_en
      from identity.rules_versions r
      where r.version = identity.current_rules_version()
    )
    select c.v,
           coalesce(c.localized, c.body_en),
           case when c.localized is null then 'en' else get_rules.lang end,
           exists (
             select from identity.rules_acceptances ra
             where ra.account_id = caller and ra.version = c.v
           )
    from chosen c;
end
$$;

-- Accepting ----------------------------------------------------------------------

-- Records that the caller accepted `version`, which must be the current one
-- (kv:rules_outdated otherwise, so the member reads the newest text). An
-- account at the rules step becomes active. Returns the caller's state.
create function api.accept_rules(version integer)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_state text;
  current_version integer := identity.current_rules_version();
  added integer;
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  select a.access_state into caller_state from identity.accounts a where a.account_id = caller;
  if not found then
    raise exception 'kv:not_found';
  end if;
  if caller_state not in ('pending_rules', 'active', 'suspended', 'deletion_pending') then
    raise exception 'kv:invalid_transition';
  end if;
  if current_version is null or accept_rules.version is distinct from current_version then
    raise exception 'kv:rules_outdated';
  end if;

  insert into identity.rules_acceptances (account_id, version)
  values (caller, current_version)
  on conflict do nothing;
  get diagnostics added = row_count;
  if added = 1 then
    perform kernel.emit('rules.accepted',
      jsonb_build_object('account_id', caller, 'version', current_version));
  end if;

  if caller_state = 'pending_rules' then
    return identity.advance(caller, 'rules_accepted');
  end if;
  return caller_state;
end
$$;

-- Publishing (admin) ---------------------------------------------------------------

-- Publishes a new version and returns its number. Every member has to accept
-- it before they can post, comment or message again; reading is not affected.
create function api.publish_rules(body_en text, body_fr text default null, body_lou text default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := identity.require_admin();
  next_version integer;
begin
  if publish_rules.body_en is null or btrim(publish_rules.body_en) = '' then
    raise exception 'kv:invalid';
  end if;
  -- One publisher at a time, so two admins cannot take the same number.
  lock table identity.rules_versions in exclusive mode;
  select coalesce(max(r.version), 0) + 1 into next_version from identity.rules_versions r;
  insert into identity.rules_versions (version, body_en, body_fr, body_lou, published_by)
  values (
    next_version,
    publish_rules.body_en,
    nullif(btrim(publish_rules.body_fr), ''),
    nullif(btrim(publish_rules.body_lou), ''),
    caller
  );
  perform kernel.emit('rules.published', jsonb_build_object('version', next_version));
  return next_version;
end
$$;

-- Privileges --------------------------------------------------------------------

revoke execute on function
  api.get_rules(text),
  api.accept_rules(integer),
  api.publish_rules(text, text, text)
from public, anon;
grant execute on function
  api.get_rules(text),
  api.accept_rules(integer),
  api.publish_rules(text, text, text)
to authenticated, service_role;

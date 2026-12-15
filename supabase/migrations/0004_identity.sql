-- 0004 identity (K26): accounts, access states, roles, active days, sign-in
-- methods, and the rules tables the participation predicate reads.
--
-- Access states change in one place: identity.advance(account, step). A guard
-- trigger refuses any other change to access_state, so no RPC can set it.
-- The rules RPCs, screen and seed come with K31; invite codes with K30; the
-- age check RPC with K29.

create schema if not exists identity;
revoke all on schema identity from public, anon;
grant usage on schema identity to authenticated, service_role;

alter default privileges in schema identity revoke execute on functions from public;
alter default privileges in schema identity revoke execute on functions from anon, authenticated;

-- Defaults (owned by identity; change in kernel.config, not in code) ----------

insert into kernel.config (key, value) values
  -- invite_only | approval | open (K30 adds the admin RPC that changes it).
  ('identity.signup_mode', '"invite_only"'),
  -- Days an age_ineligible account is kept before it is purged (K29).
  ('identity.age_ineligible_retention_days', '30'),
  -- Days between a deletion request and the purge (spec 3.12).
  ('identity.deletion_grace_days', '14'),
  -- An active day is a calendar day in this time zone.
  ('identity.day_time_zone', '"America/Chicago"')
on conflict (key) do nothing;

-- Tables -------------------------------------------------------------------

create table identity.accounts (
  account_id uuid primary key references auth.users (id) on delete cascade,
  access_state text not null default 'pending_age' check (access_state in (
    'pending_age', 'pending_invite', 'pending_approval', 'pending_rules',
    'active', 'suspended', 'deletion_pending', 'age_ineligible'
  )),
  -- The state a deletion request returns to when it is cancelled.
  resume_state text check (resume_state in (
    'pending_age', 'pending_invite', 'pending_approval', 'pending_rules', 'active', 'suspended'
  )),
  ui_language text check (ui_language in ('en', 'fr', 'lou')),
  -- The age check stores the result, the method and the time, never the birth date.
  age_checked_at timestamptz,
  age_method text check (age_method in ('self_declared', 'store_signal')),
  purge_at timestamptz,
  state_changed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index accounts_purge_at on identity.accounts (purge_at) where purge_at is not null;

create table identity.roles (
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  role text not null check (role in ('admin', 'moderator')),
  granted_by uuid references identity.accounts (account_id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (account_id, role)
);

create table identity.active_days (
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  day date not null,
  primary key (account_id, day)
);

create table identity.sign_in_methods (
  id text primary key check (id ~ '^[a-z][a-z0-9_]*$'),
  enabled boolean not null default true,
  sort integer not null default 0
);
insert into identity.sign_in_methods (id, sort) values ('google', 1), ('apple', 2), ('email', 3);

-- Rules versions are published, never edited; K31 adds the RPCs and version 1.
create table identity.rules_versions (
  version integer primary key check (version > 0),
  body_en text not null check (length(btrim(body_en)) > 0),
  body_fr text,
  body_lou text,
  published_by uuid references identity.accounts (account_id) on delete set null,
  published_at timestamptz not null default now()
);

create table identity.rules_acceptances (
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  version integer not null references identity.rules_versions (version),
  accepted_at timestamptz not null default now(),
  primary key (account_id, version)
);

alter table identity.accounts enable row level security;
alter table identity.roles enable row level security;
alter table identity.active_days enable row level security;
alter table identity.sign_in_methods enable row level security;
alter table identity.rules_versions enable row level security;
alter table identity.rules_acceptances enable row level security;

-- Read policies: an account sees its own rows and the published rules.
-- Members write nothing here directly; RPCs do it as their owner.
create policy accounts_own on identity.accounts
  for select to authenticated using (account_id = (select auth.uid()));
create policy roles_own on identity.roles
  for select to authenticated using (account_id = (select auth.uid()));
create policy active_days_own on identity.active_days
  for select to authenticated using (account_id = (select auth.uid()));
create policy sign_in_methods_enabled on identity.sign_in_methods
  for select to authenticated using (enabled);
create policy rules_versions_published on identity.rules_versions
  for select to authenticated using (published_at <= now());
create policy rules_acceptances_own on identity.rules_acceptances
  for select to authenticated using (account_id = (select auth.uid()));

revoke all on all tables in schema identity from public, anon, authenticated;
grant select on all tables in schema identity to authenticated;
grant select, insert, update, delete on all tables in schema identity to service_role;

-- Access-state guard ---------------------------------------------------------

-- New rows start in pending_age, and access_state changes only inside
-- identity.advance (which sets identity.advancing for its own update).
create function identity.guard_access_state()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('identity.advancing', true), '') = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' and new.access_state <> 'pending_age' then
    raise exception 'kv:invalid_transition';
  end if;
  if tg_op = 'UPDATE' and (new.access_state is distinct from old.access_state
                           or new.resume_state is distinct from old.resume_state) then
    raise exception 'kv:invalid_transition';
  end if;
  return new;
end
$$;

create trigger accounts_guard_access_state
  before insert or update on identity.accounts
  for each row execute function identity.guard_access_state();

-- A new auth user gets exactly one account, in pending_age --------------------

-- The language chosen before sign-up may travel in the sign-up metadata.
create function identity.on_auth_user_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  lang text := new.raw_user_meta_data ->> 'ui_language';
begin
  insert into identity.accounts (account_id, ui_language)
  values (new.id, case when lang in ('en', 'fr', 'lou') then lang end)
  on conflict (account_id) do nothing;
  return new;
end
$$;

create trigger on_auth_user_created_identity
  after insert on auth.users
  for each row execute function identity.on_auth_user_created();

-- Helpers --------------------------------------------------------------------

create function identity.config_text(key text, fallback text)
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(kernel.config(config_text.key) #>> '{}', config_text.fallback)
$$;

-- The newest published rules version, or null when none is published.
create function identity.current_rules_version()
returns integer
language sql
stable
set search_path = ''
as $$
  select max(r.version) from identity.rules_versions r where r.published_at <= now()
$$;

create function identity.rules_accepted(account uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select identity.current_rules_version() is null
      or exists (
        select from identity.rules_acceptances a
        where a.account_id = rules_accepted.account
          and a.version = identity.current_rules_version()
      )
$$;

-- The state machine ------------------------------------------------------------
--
-- Steps and the transitions they allow:
--   age_adult         pending_age -> by signup_mode: pending_invite | pending_approval | pending_rules
--   age_minor         pending_age -> age_ineligible (purge after the retention days)
--   invite_redeemed   pending_invite -> pending_rules
--   approved          pending_approval -> pending_rules
--   rules_accepted    pending_rules -> active (current rules must be accepted; emits account.activated)
--   suspend           active -> suspended
--   reinstate         suspended -> active
--   request_deletion  any pending state, active, suspended -> deletion_pending
--   cancel_deletion   deletion_pending -> the state it came from
-- Anything else raises kv:invalid_transition. age_ineligible is terminal.
create function identity.advance(account uuid, step text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  current_state text;
  came_from text;
  next_state text;
  mode text;
begin
  if step not in ('age_adult', 'age_minor', 'invite_redeemed', 'approved', 'rules_accepted',
                  'suspend', 'reinstate', 'request_deletion', 'cancel_deletion') then
    raise exception 'kv:invalid';
  end if;

  select a.access_state, a.resume_state into current_state, came_from
  from identity.accounts a
  where a.account_id = advance.account
  for update;
  if not found then
    raise exception 'kv:not_found';
  end if;

  if step = 'age_adult' and current_state = 'pending_age' then
    mode := identity.config_text('identity.signup_mode', 'invite_only');
    next_state := case mode
      when 'open' then 'pending_rules'
      when 'approval' then 'pending_approval'
      else 'pending_invite'
    end;
  elsif step = 'age_minor' and current_state = 'pending_age' then
    next_state := 'age_ineligible';
  elsif step = 'invite_redeemed' and current_state = 'pending_invite' then
    next_state := 'pending_rules';
  elsif step = 'approved' and current_state = 'pending_approval' then
    next_state := 'pending_rules';
  elsif step = 'rules_accepted' and current_state = 'pending_rules' then
    if not identity.rules_accepted(advance.account) then
      raise exception 'kv:rules_not_accepted';
    end if;
    next_state := 'active';
  elsif step = 'suspend' and current_state = 'active' then
    next_state := 'suspended';
  elsif step = 'reinstate' and current_state = 'suspended' then
    next_state := 'active';
  elsif step = 'request_deletion' and current_state in (
    'pending_age', 'pending_invite', 'pending_approval', 'pending_rules', 'active', 'suspended'
  ) then
    next_state := 'deletion_pending';
  elsif step = 'cancel_deletion' and current_state = 'deletion_pending' then
    next_state := coalesce(came_from, 'pending_age');
  else
    raise exception 'kv:invalid_transition';
  end if;

  perform set_config('identity.advancing', 'on', true);
  update identity.accounts a
  set access_state = next_state,
      resume_state = case when next_state = 'deletion_pending' then current_state end,
      purge_at = case
        when next_state = 'age_ineligible' then now() + make_interval(
          days => kernel.config_int('identity.age_ineligible_retention_days', 30))
        when next_state = 'deletion_pending' then now() + make_interval(
          days => kernel.config_int('identity.deletion_grace_days', 14))
      end,
      state_changed_at = now()
  where a.account_id = advance.account;
  perform set_config('identity.advancing', '', true);

  if step = 'rules_accepted' then
    perform kernel.emit('account.activated', jsonb_build_object('account_id', advance.account));
  elsif step = 'request_deletion' then
    perform kernel.emit('account.deletion_requested', jsonb_build_object('account_id', advance.account));
  elsif step = 'cancel_deletion' then
    perform kernel.emit('account.deletion_cancelled', jsonb_build_object('account_id', advance.account));
  end if;

  return next_state;
end
$$;

-- Predicates for other modules ----------------------------------------------------
--
-- Security definer so RLS policies in other modules can call them while the
-- caller cannot read identity tables beyond their own rows.

-- Null when the account may take part; otherwise 'not_active' or 'rules_not_accepted'.
create function identity.participation_problem(account uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not exists (
      select from identity.accounts a
      where a.account_id = participation_problem.account and a.access_state = 'active'
    ) then 'not_active'
    when not identity.rules_accepted(participation_problem.account) then 'rules_not_accepted'
  end
$$;

create function identity.can_participate(account uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select identity.participation_problem(can_participate.account) is null
$$;

-- For write RPCs: raises kv:not_active or kv:rules_not_accepted.
create function identity.require_participant(account uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  problem text := identity.participation_problem(require_participant.account);
begin
  if problem is not null then
    raise exception 'kv:%', problem;
  end if;
end
$$;

create function identity.has_role(account uuid, role text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select from identity.roles r
    where r.account_id = has_role.account and r.role = has_role.role
  )
$$;

-- Distinct days the account opened the app.
create function identity.active_days(account uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from identity.active_days d where d.account_id = active_days.account
$$;

-- Privileges ----------------------------------------------------------------------

revoke execute on all functions in schema identity from public, anon, authenticated;
grant execute on all functions in schema identity to service_role;
grant execute on function
  identity.participation_problem(uuid),
  identity.can_participate(uuid),
  identity.require_participant(uuid),
  identity.has_role(uuid, text),
  identity.active_days(uuid)
to authenticated;

-- api ---------------------------------------------------------------------------------

-- Where the caller stands at the gate: their access state, and the rules
-- version they still have to accept (null when nothing is due).
create function api.get_gate()
returns table (state text, rules_version_due integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query
    select a.access_state,
           case when identity.rules_accepted(caller) then null
                else identity.current_rules_version() end
    from identity.accounts a
    where a.account_id = caller;
  if not found then
    raise exception 'kv:not_found';
  end if;
end
$$;

-- Records today as an active day, once per day (called when the session
-- refreshes). True when today was new. Refused for age_ineligible accounts.
create function api.touch_active_day()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_state text;
  today date := (now() at time zone identity.config_text('identity.day_time_zone', 'America/Chicago'))::date;
  added integer;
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
  insert into identity.active_days (account_id, day) values (caller, today)
  on conflict do nothing;
  get diagnostics added = row_count;
  return added = 1;
end
$$;

revoke execute on function api.get_gate(), api.touch_active_day() from public, anon;
grant execute on function api.get_gate(), api.touch_active_day() to authenticated;

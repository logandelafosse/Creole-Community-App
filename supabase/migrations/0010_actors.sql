-- 0010 actors (K34): anything that authors posts and can be followed.
-- An actor is a member (one per account) or a page (an organization).
--
-- The member actor and its empty profile are made by a trigger this module
-- places on identity.accounts when an account becomes active; identity never
-- calls actors. The actor is active only while its account is active, so a
-- suspended or deletion_pending member is hidden from every view.
-- Profile editing comes with K36, media with K35, claims and the directory later.

create schema if not exists actors;
revoke all on schema actors from public, anon;
grant usage on schema actors to authenticated, service_role;

alter default privileges in schema actors revoke execute on functions from public;
alter default privileges in schema actors revoke execute on functions from anon, authenticated;

-- Tables -------------------------------------------------------------------

create table actors.actors (
  actor_id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('member', 'page')),
  status text not null default 'active' check (status in ('active', 'inactive')),
  -- Members only: the account behind the actor.
  account_id uuid unique references identity.accounts (account_id) on delete cascade,
  created_at timestamptz not null default now(),
  check ((kind = 'member') = (account_id is not null))
);

create table actors.member_profiles (
  actor_id uuid primary key references actors.actors (actor_id) on delete cascade,
  display_name text check (length(btrim(display_name)) between 1 and 60),
  -- Points at media (K35).
  avatar_media_id uuid,
  bio text check (length(bio) <= 500),
  place text check (length(place) <= 80),
  -- Languages the member uses, as ISO 639 codes (lou for Kouri-Vini).
  languages text[] not null default '{}'
    check (cardinality(languages) <= 10
           and array_to_string(languages, ',') ~ '^([a-z]{2,3}(,|$))*$'),
  -- How well the member knows Kouri-Vini; null when not said.
  kv_level text check (kv_level in ('learning', 'conversational', 'fluent', 'native')),
  updated_at timestamptz not null default now()
);

create table actors.organization_types (
  code text primary key check (code ~ '^[a-z][a-z0-9_]*$'),
  sort integer not null default 0
);
insert into actors.organization_types (code, sort) values
  ('cultural', 1), ('language', 2), ('education', 3), ('music', 4), ('media', 5),
  ('food', 6), ('faith', 7), ('business', 8), ('government', 9), ('nonprofit', 10),
  ('other', 99);

create table actors.pages (
  actor_id uuid primary key references actors.actors (actor_id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  description text check (length(description) <= 2000),
  organization_type text references actors.organization_types (code),
  -- {email, phone, website, address}; shape checked by the RPCs that write it.
  contact jsonb not null default '{}' check (jsonb_typeof(contact) = 'object'),
  links text[] not null default '{}',
  hours jsonb,
  claimed boolean not null default false,
  -- Pages imported by a source (sync-sources) keep the source's key.
  source text,
  external_id text,
  updated_at timestamptz not null default now(),
  unique (source, external_id),
  check ((source is null) = (external_id is null))
);

create table actors.page_roles (
  page_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  role text not null default 'manager' check (role = 'manager'),
  granted_at timestamptz not null default now(),
  primary key (page_actor_id, account_id)
);
create index page_roles_account on actors.page_roles (account_id);

alter table actors.actors enable row level security;
alter table actors.member_profiles enable row level security;
alter table actors.organization_types enable row level security;
alter table actors.pages enable row level security;
alter table actors.page_roles enable row level security;

-- Read policies: members (accounts that may take part) see active actors.
-- Nobody signed out, and no account still at the gate, sees a profile.
create policy actors_active on actors.actors
  for select to authenticated
  using (status = 'active' and (select identity.can_participate((select auth.uid()))));
create policy member_profiles_visible on actors.member_profiles
  for select to authenticated
  using (actor_id in (select a.actor_id from actors.actors a));
create policy pages_visible on actors.pages
  for select to authenticated
  using (actor_id in (select a.actor_id from actors.actors a));
create policy organization_types_all on actors.organization_types
  for select to authenticated using (true);
create policy page_roles_own on actors.page_roles
  for select to authenticated using (account_id = (select auth.uid()));

revoke all on all tables in schema actors from public, anon, authenticated;
grant select on all tables in schema actors to authenticated;
grant select, insert, update, delete on all tables in schema actors to service_role;

-- The member actor follows the account's access state ---------------------------

create function actors.on_account_state()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_actor uuid;
begin
  if new.access_state = 'active' then
    insert into actors.actors (kind, account_id) values ('member', new.account_id)
    on conflict (account_id) do update set status = 'active'
    returning actor_id into new_actor;
    insert into actors.member_profiles (actor_id) values (new_actor)
    on conflict (actor_id) do nothing;
  else
    update actors.actors a set status = 'inactive'
    where a.account_id = new.account_id and a.status <> 'inactive';
  end if;
  return new;
end
$$;

create trigger accounts_member_actor
  after update of access_state on identity.accounts
  for each row
  when (old.access_state is distinct from new.access_state)
  execute function actors.on_account_state();

-- Predicates for other modules ------------------------------------------------------

-- The account's member actor (active or not), or null.
create function actors.actor_of(account uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select a.actor_id from actors.actors a where a.account_id = actor_of.account
$$;

-- True when the account may post, follow or act as this actor: its own active
-- member actor, or an active page it manages while its own actor is active.
create function actors.can_act_as(account uuid, actor uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select from actors.actors me
    where me.account_id = can_act_as.account and me.status = 'active'
      and (
        me.actor_id = can_act_as.actor
        or exists (
          select from actors.actors p
          join actors.page_roles r on r.page_actor_id = p.actor_id
          where p.actor_id = can_act_as.actor and p.kind = 'page' and p.status = 'active'
            and r.account_id = can_act_as.account
        )
      )
  )
$$;

-- Creates or refreshes a page imported by a source; returns its actor id.
-- Server only (sync-sources). A claimed page keeps the details its managers set.
create function actors.upsert_organization(
  source text,
  external_id text,
  name text,
  description text default null,
  organization_type text default null,
  contact jsonb default '{}',
  links text[] default '{}'
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  page uuid;
begin
  if coalesce(btrim(upsert_organization.source), '') = ''
     or coalesce(btrim(upsert_organization.external_id), '') = '' then
    raise exception 'kv:invalid';
  end if;

  select p.actor_id into page
  from actors.pages p
  where p.source = upsert_organization.source and p.external_id = upsert_organization.external_id
  for update;

  if page is null then
    insert into actors.actors (kind) values ('page') returning actor_id into page;
    insert into actors.pages (actor_id, name, description, organization_type, contact, links,
                              source, external_id)
    values (page, upsert_organization.name, upsert_organization.description,
            upsert_organization.organization_type, coalesce(upsert_organization.contact, '{}'),
            coalesce(upsert_organization.links, '{}'), upsert_organization.source,
            upsert_organization.external_id);
  else
    update actors.pages p
    set name = upsert_organization.name,
        description = upsert_organization.description,
        organization_type = upsert_organization.organization_type,
        contact = coalesce(upsert_organization.contact, '{}'),
        links = coalesce(upsert_organization.links, '{}'),
        updated_at = now()
    where p.actor_id = page and not p.claimed;
  end if;
  return page;
end
$$;

revoke execute on all functions in schema actors from public, anon, authenticated;
grant execute on all functions in schema actors to service_role;
grant execute on function actors.actor_of(uuid), actors.can_act_as(uuid, uuid) to authenticated;

-- api ---------------------------------------------------------------------------------

-- A member profile or a page. Active actors only, for members only (RLS above).
create view api.actor_view with (security_invoker = true) as
select
  a.actor_id,
  a.kind,
  coalesce(m.display_name, p.name) as name,
  m.avatar_media_id,
  m.bio,
  m.place,
  m.languages,
  m.kv_level,
  p.description,
  p.organization_type,
  p.contact,
  p.links,
  p.hours,
  p.claimed
from actors.actors a
left join actors.member_profiles m on m.actor_id = a.actor_id
left join actors.pages p on p.actor_id = a.actor_id
where a.status = 'active';

-- The actors the caller can act as: their own member actor, then pages they manage.
create view api.my_actors with (security_invoker = true) as
select a.actor_id, a.kind, coalesce(m.display_name, p.name) as name, m.avatar_media_id
from actors.actors a
left join actors.member_profiles m on m.actor_id = a.actor_id
left join actors.pages p on p.actor_id = a.actor_id
where a.status = 'active'
  and (
    a.account_id = (select auth.uid())
    or a.actor_id in (select r.page_actor_id from actors.page_roles r)
  );

revoke all on api.actor_view, api.my_actors from public, anon, authenticated;
grant select on api.actor_view, api.my_actors to authenticated, service_role;

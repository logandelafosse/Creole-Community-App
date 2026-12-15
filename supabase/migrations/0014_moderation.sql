-- 0014 moderation core (K38): the one gate every write passes, and the
-- registries that let higher modules plug in without moderation knowing them.
--
-- moderation.admit(action_kind, text) reads auth.uid() and answers allow,
-- hold or reject with a reason code. It checks, in order: the onboarding gate,
-- an active suspension, and the word filter. Rate limits and trust tiers join
-- it in K39. Write RPCs call it first and stop with moderation.require():
--
--   perform moderation.require(moderation.admit('follow'));
--
-- Reason codes are listed in moderation.reason_codes; each has a plain
-- English message at errors.<code> in the catalog.

create schema if not exists moderation;
revoke all on schema moderation from public, anon;
grant usage on schema moderation to authenticated, service_role;

alter default privileges in schema moderation revoke execute on functions from public;
alter default privileges in schema moderation revoke execute on functions from anon, authenticated;

-- Registries ---------------------------------------------------------------

-- Each reportable type registers how to snapshot it, hide it, find its scope
-- and find the account behind it (K41 registers `profile`; content and groups
-- register their own in their migrations).
create table moderation.subject_types (
  type text primary key check (type ~ '^[a-z_]+$'),
  snapshot_fn regprocedure not null,
  set_hidden_fn regprocedure not null,
  scope_fn regprocedure not null,
  owner_fn regprocedure not null,
  created_at timestamptz not null default now()
);

-- Who may act where. `global` is moderators; the groups migration adds `group`.
create table moderation.scopes (
  kind text primary key check (kind ~ '^[a-z_]+$'),
  authority_fn regprocedure not null,
  created_at timestamptz not null default now()
);

create table moderation.reason_codes (
  code text primary key check (code ~ '^[a-z_]+$')
);

-- Rules --------------------------------------------------------------------

-- Terms are stored normalized (lowercase, no accents) and match whole words.
create table moderation.word_filter (
  term text primary key check (term = kernel.normalize(term)),
  list text not null check (list in ('block', 'hold')),
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now()
);

create table moderation.sanctions (
  sanction_id uuid primary key default gen_random_uuid(),
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  kind text not null check (kind in ('warning', 'suspension')),
  starts_at timestamptz not null default now(),
  -- A suspension's end; null for a warning. A suspension needs an end.
  until timestamptz,
  case_id uuid,
  created_at timestamptz not null default now(),
  check ((kind = 'suspension') = (until is not null)),
  check (until is null or until > starts_at)
);
create index sanctions_account on moderation.sanctions (account_id, until desc);

-- Subjects a moderator or organizer has hidden. set_hidden_fn keeps the
-- owning module's copy in step; this table is what is_hidden reads.
create table moderation.hidden_subjects (
  subject_type text not null references moderation.subject_types (type),
  subject_id uuid not null,
  hidden_at timestamptz not null default now(),
  primary key (subject_type, subject_id)
);

alter table moderation.subject_types enable row level security;
alter table moderation.scopes enable row level security;
alter table moderation.reason_codes enable row level security;
alter table moderation.word_filter enable row level security;
alter table moderation.sanctions enable row level security;
alter table moderation.hidden_subjects enable row level security;

revoke all on all tables in schema moderation from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema moderation to service_role;

insert into moderation.reason_codes (code) values
  ('unauthenticated'),
  ('not_active'),
  ('rules_not_accepted'),
  ('suspended'),
  ('rate_limited'),
  ('blocked_term'),
  ('held_term'),
  ('held_for_review');

-- Authority ----------------------------------------------------------------

-- Global scope: moderators and admins. scope_id is unused.
create function moderation.global_authority(account uuid, scope_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select identity.has_role(global_authority.account, 'moderator')
      or identity.has_role(global_authority.account, 'admin')
$$;

insert into moderation.scopes (kind, authority_fn)
values ('global', 'moderation.global_authority(uuid,uuid)');

-- The gate -----------------------------------------------------------------

create type moderation.admission as (
  decision text,
  reason_code text,
  retry_at timestamptz
);

-- The first block-list term in `body`, else the first hold-list term, else null.
create function moderation.filter_match(body text)
returns table (list text, term text)
language sql
stable
security definer
set search_path = ''
as $$
  select w.list, w.term
  from moderation.word_filter w
  where kernel.normalize(filter_match.body) ~ (
    '\m' || regexp_replace(w.term, '([.\\+*?\[^\]$(){}=!<>|:#-])', '\\\1', 'g') || '\M'
  )
  order by (w.list = 'block') desc, w.term
  limit 1
$$;

create function moderation.admit(action_kind text, body text default null)
returns moderation.admission
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  account uuid := auth.uid();
  problem text;
  suspended_until timestamptz;
  hit record;
begin
  if action_kind not in (
    'post', 'comment', 'message', 'profile', 'page', 'group', 'event',
    'report', 'follow', 'join_group', 'claim', 'unfurl'
  ) then
    raise exception 'kv:invalid' using detail = 'unknown action kind ' || coalesce(action_kind, 'null');
  end if;

  if account is null then
    return ('reject', 'unauthenticated', null)::moderation.admission;
  end if;

  problem := identity.participation_problem(account);
  if problem is not null then
    return ('reject', problem, null)::moderation.admission;
  end if;

  select max(s.until) into suspended_until
  from moderation.sanctions s
  where s.account_id = account
    and s.kind = 'suspension'
    and s.starts_at <= now()
    and s.until > now();
  if suspended_until is not null then
    return ('reject', 'suspended', suspended_until)::moderation.admission;
  end if;

  if body is not null then
    select * into hit from moderation.filter_match(body);
    if found and hit.list = 'block' then
      return ('reject', 'blocked_term', null)::moderation.admission;
    elsif found then
      return ('hold', 'held_term', null)::moderation.admission;
    end if;
  end if;

  return ('allow', null, null)::moderation.admission;
end
$$;

-- Stop a write on reject (raises kv:<reason_code>); otherwise give the
-- decision, 'allow' or 'hold', for the caller to store.
create function moderation.require(gate moderation.admission)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if gate.decision = 'reject' then
    raise exception 'kv:%', gate.reason_code;
  end if;
  return gate.decision;
end
$$;

-- Whether a moderator or organizer has hidden this subject.
create function moderation.is_hidden(subject_type text, subject_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select from moderation.hidden_subjects h
    where h.subject_type = is_hidden.subject_type and h.subject_id = is_hidden.subject_id
  )
$$;

revoke execute on all functions in schema moderation from public, anon, authenticated;
grant execute on function moderation.admit(text, text) to authenticated, service_role;
grant execute on function moderation.require(moderation.admission) to authenticated, service_role;
grant execute on function moderation.is_hidden(text, uuid) to authenticated, service_role;

-- Existing writes pass the gate --------------------------------------------
-- Same bodies as before, with admit() after the participant check. A held
-- term in a profile still saves: profiles have no review queue yet (K41).

create or replace function actors.update_my_profile(account uuid, patch jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid;
  allowed constant text[] := array[
    'display_name', 'bio', 'place', 'languages', 'kv_level', 'avatar_media_id'];
  avatar uuid;
begin
  perform identity.require_participant(update_my_profile.account);
  perform moderation.require(moderation.admit('profile', concat_ws(' ',
    patch ->> 'display_name', patch ->> 'bio', patch ->> 'place')));
  me := actors.actor_of(update_my_profile.account);
  if me is null then
    raise exception 'kv:not_found';
  end if;
  if patch is null or jsonb_typeof(patch) <> 'object'
     or exists (select from jsonb_object_keys(patch) k where k <> all (allowed))
     or (patch ? 'display_name' and nullif(btrim(patch ->> 'display_name'), '') is null)
     or (patch ? 'languages' and jsonb_typeof(patch -> 'languages') not in ('array', 'null')) then
    raise exception 'kv:invalid';
  end if;

  if patch ? 'avatar_media_id' and patch ->> 'avatar_media_id' is not null then
    avatar := (patch ->> 'avatar_media_id')::uuid;
    if not exists (
      select from media.media m
      where m.media_id = avatar and m.owner_account_id = update_my_profile.account
        and m.purpose = 'avatar'
    ) then
      raise exception 'kv:invalid';
    end if;
  end if;

  update actors.member_profiles m set
    display_name = case when patch ? 'display_name'
      then btrim(patch ->> 'display_name') else m.display_name end,
    bio = case when patch ? 'bio' then nullif(btrim(patch ->> 'bio'), '') else m.bio end,
    place = case when patch ? 'place' then nullif(btrim(patch ->> 'place'), '') else m.place end,
    languages = case when patch ? 'languages'
      then array(
        select distinct lower(btrim(l))
        from jsonb_array_elements_text(case when jsonb_typeof(patch -> 'languages') = 'array'
                                            then patch -> 'languages' else '[]' end) l)
      else m.languages end,
    kv_level = case when patch ? 'kv_level' then patch ->> 'kv_level' else m.kv_level end,
    avatar_media_id = case when patch ? 'avatar_media_id' then avatar else m.avatar_media_id end,
    setup_done_at = coalesce(m.setup_done_at, now()),
    updated_at = now()
  where m.actor_id = me;

  perform kernel.emit('profile.updated', jsonb_build_object('actor_id', me));
exception
  when check_violation or invalid_text_representation then
    raise exception 'kv:invalid';
end
$$;

create or replace function media.register_media(
  account uuid, media_id uuid, purpose text, width integer, height integer, bytes integer
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  bucket text := case when register_media.purpose = 'claim' then 'claims' else 'media' end;
  folder text := register_media.account::text || '/' || register_media.media_id::text;
  needed text[] := case when register_media.purpose = 'claim' then array['full.jpg']
                        else array['thumb.jpg', 'feed.jpg', 'full.jpg'] end;
  found_files integer;
begin
  perform identity.require_participant(register_media.account);
  perform moderation.require(moderation.admit(
    case when register_media.purpose = 'avatar' then 'profile' else register_media.purpose end));
  if register_media.purpose not in ('avatar', 'post', 'group', 'claim')
     or register_media.bytes is null
     or register_media.bytes > kernel.config_int('media.max_bytes', 10485760) then
    raise exception 'kv:invalid';
  end if;

  if to_regclass('storage.objects') is not null then
    execute 'select count(*) from storage.objects o
             where o.bucket_id = $1 and o.name = any($2)'
      into found_files
      using bucket, array(select folder || '/' || f from unnest(needed) f);
    if found_files < cardinality(needed) then
      raise exception 'kv:not_found';
    end if;
  end if;

  insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
  values (register_media.media_id, register_media.account, register_media.purpose, bucket,
          folder, register_media.width, register_media.height, register_media.bytes);

  perform kernel.emit('media.registered', jsonb_build_object(
    'media_id', register_media.media_id, 'purpose', register_media.purpose));
  return register_media.media_id;
exception
  when unique_violation then
    raise exception 'kv:conflict';
  when check_violation then
    raise exception 'kv:invalid';
end
$$;

create or replace function graph.follow(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me(follow.account);
  added integer;
begin
  perform moderation.require(moderation.admit('follow'));
  perform graph.require_other(me, follow.actor);
  if exists (
    select from graph.blocks k
    where (k.blocker_actor_id = me and k.blocked_actor_id = follow.actor)
       or (k.blocker_actor_id = follow.actor and k.blocked_actor_id = me)
  ) then
    raise exception 'kv:not_found';
  end if;

  insert into graph.follows (follower_actor_id, followee_actor_id)
  values (me, follow.actor)
  on conflict do nothing;
  get diagnostics added = row_count;

  if added > 0 then
    perform kernel.emit('follow.created', jsonb_build_object(
      'follower_actor_id', me,
      'followee_actor_id', follow.actor,
      'recipient_actor_ids', jsonb_build_array(follow.actor)));
  end if;
end
$$;

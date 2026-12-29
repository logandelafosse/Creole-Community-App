-- 0167 professions: a member can say what they do for work, and others can find them by it.
--
-- * A profile holds up to three professions from one list (Logan's choice, 2026-12-29: a list
--   only, no words of a member's own). They are codes; the app's catalog has the names. The
--   list is the check below, and PROFESSIONS in packages/actors/src/professions.ts repeats
--   it (a test compares the two). To add one, write the check again with it.
-- * They show wherever the rest of the profile shows, to the same people, and are optional.
--   They are erased with the profile, and kept in the copy of a reported profile, because a
--   false claim to be a nurse is a reason to report one.
-- * api.list_people finds members by profession, name or place, and by whether they speak
--   Kouri-Vini. It lists only members who chose a profession: nobody is listed who didn't
--   put themselves there. A hidden, suspended or leaving member, a robot, and anyone with a
--   block either way or a mute by the caller is left out, as in api.list_organizations.
--
-- The functions and the view are written out from their newest versions (0014, 0016, 0100).

alter table actors.member_profiles
  add column professions text[] not null default '{}'
    constraint member_profiles_professions_check check (
      cardinality(professions) <= 3
      and professions <@ array[
      'accountant', 'artist', 'barber', 'builder', 'business_owner', 'caregiver', 'carpenter',
      'child_care', 'cleaner', 'clergy', 'cook', 'counselor', 'craftsperson', 'dentist',
      'designer', 'doctor', 'driver', 'electrician', 'engineer', 'farmer', 'financial_agent',
      'first_responder', 'fisher', 'government_worker', 'historian', 'hospitality', 'hvac',
      'interpreter', 'it_support', 'journalist', 'landscaper', 'lawyer', 'librarian',
      'mechanic', 'musician', 'notary', 'nurse', 'office_worker', 'painter', 'pharmacist',
      'photographer', 'plant_worker', 'plumber', 'real_estate_agent', 'roofer', 'sales',
      'scientist', 'software_developer', 'tailor', 'teacher', 'therapist', 'tour_guide',
      'veterinarian', 'welder', 'writer'
      ]::text[]);

-- The order of the list, for the members who are on it.
create index member_profiles_people
  on actors.member_profiles (kernel.normalize(display_name), actor_id)
  where professions <> '{}' and display_name is not null;

create or replace function actors.update_my_profile(account uuid, patch jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid;
  allowed constant text[] := array[
    'display_name', 'bio', 'place', 'languages', 'kv_level', 'avatar_media_id',
    'professions'];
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
     or (patch ? 'languages' and jsonb_typeof(patch -> 'languages') not in ('array', 'null'))
     or (patch ? 'professions'
         and jsonb_typeof(patch -> 'professions') not in ('array', 'null')) then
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
    professions = case when patch ? 'professions'
      then array(
        select p
        from jsonb_array_elements_text(case when jsonb_typeof(patch -> 'professions') = 'array'
                                            then patch -> 'professions' else '[]' end)
          with ordinality x (p, ord)
        group by p order by min(ord))
      else m.professions end,
    setup_done_at = coalesce(m.setup_done_at, now()),
    updated_at = now()
  where m.actor_id = me;

  perform kernel.emit('profile.updated', jsonb_build_object('actor_id', me));
exception
  when check_violation or invalid_text_representation then
    raise exception 'kv:invalid';
end
$$;

create or replace view api.my_profile with (security_invoker = true) as
select
  m.actor_id,
  m.display_name,
  m.avatar_media_id,
  m.bio,
  m.place,
  m.languages,
  m.kv_level,
  m.setup_done_at is not null as setup_done,
  m.professions
from actors.member_profiles m
join actors.actors a on a.actor_id = m.actor_id
where a.account_id = (select auth.uid());

create or replace view api.actor_view with (security_invoker = true) as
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
  p.claimed,
  m.professions
from actors.actors a
left join actors.member_profiles m on m.actor_id = a.actor_id
left join actors.pages p on p.actor_id = a.actor_id
where a.status = 'active'
  and (
    (not moderation.is_hidden('profile', a.actor_id)
     and (not graph.blocked_between(actors.actor_of((select auth.uid())), a.actor_id)
          or graph.sees_past_block((select auth.uid()), a.actor_id)))
    or ((select auth.uid()) is not null and a.account_id = (select auth.uid()))
    or ((select auth.uid()) is not null
        and a.actor_id in (select r.page_actor_id from actors.page_roles r
                           where r.account_id = (select auth.uid())))
  );

create or replace function actors.profile_snapshot(subject_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'actor_id', a.actor_id,
    'kind', a.kind,
    'status', a.status,
    'display_name', coalesce(m.display_name, p.name),
    'bio', coalesce(m.bio, p.description),
    'place', m.place,
    'avatar_media_id', m.avatar_media_id,
    'languages', to_jsonb(m.languages),
    'kv_level', m.kv_level,
    'professions', to_jsonb(m.professions))
  from actors.actors a
  left join actors.member_profiles m on m.actor_id = a.actor_id
  left join actors.pages p on p.actor_id = a.actor_id
  where a.actor_id = profile_snapshot.subject_id
$$;

-- Finding people -------------------------------------------------------------------------

-- Members who chose a profession, by name, 30 at a time. `profession` is one code, `search`
-- matches the name or the place, `speaks_kv` keeps those who say they hold a conversation in
-- Kouri-Vini or better, or who list it as a language and give no level. `cursor` is the
-- next_cursor of the last row already shown.
create function actors.list_people(
  account uuid,
  profession text default null,
  search text default null,
  speaks_kv boolean default false,
  cursor text default null
)
returns table (
  actor_id uuid, name text, avatar_media_id uuid, place text, languages text[], kv_level text,
  professions text[], next_cursor text
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  page_size constant integer := 30;
  me uuid;
  term text := kernel.normalize(list_people.search);
  pattern text := '%' || replace(replace(replace(term, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  after_name text;
  after_id uuid;
begin
  perform identity.require_participant(list_people.account);
  me := actors.actor_of(list_people.account);
  if list_people.cursor is not null then
    select c.name_key, c.id into after_name, after_id
    from actors.decode_cursor(list_people.cursor) c;
  end if;

  return query
  with found as (
    select m.actor_id, m.display_name, m.avatar_media_id, m.place, m.languages, m.kv_level,
           m.professions, kernel.normalize(m.display_name) as name_key
    from actors.member_profiles m
    join actors.actors a on a.actor_id = m.actor_id
    where a.status = 'active'
      and m.professions <> '{}' and m.display_name is not null
      and (list_people.profession is null or list_people.profession = any (m.professions))
      and (not coalesce(list_people.speaks_kv, false)
           or m.kv_level in ('conversational', 'fluent', 'native')
           or (m.kv_level is null and 'lou' = any (m.languages)))
      and (term is null
           or kernel.normalize(m.display_name) like pattern
           or kernel.normalize(m.place) like pattern)
      and (after_id is null
           or (kernel.normalize(m.display_name), m.actor_id) > (after_name, after_id))
      and not moderation.is_hidden('profile', m.actor_id)
      and not graph.hidden_between(me, m.actor_id)
    order by kernel.normalize(m.display_name), m.actor_id
    limit page_size + 1
  )
  select f.actor_id, f.display_name, f.avatar_media_id, f.place, f.languages, f.kv_level,
         f.professions,
         -- The windows see the one row too many that the limit then cuts.
         case when count(*) over () > page_size
                and row_number() over (order by f.name_key, f.actor_id) = page_size
           then actors.encode_cursor(f.name_key, f.actor_id) end
  from found f
  order by f.name_key, f.actor_id
  limit page_size;
end
$$;

revoke execute on function actors.list_people(uuid, text, text, boolean, text)
from public, anon, authenticated;
grant execute on function actors.list_people(uuid, text, text, boolean, text) to service_role;

create function api.list_people(
  profession text default null, search text default null, speaks_kv boolean default false,
  cursor text default null
)
returns table (
  actor_id uuid, name text, avatar_media_id uuid, place text, languages text[], kv_level text,
  professions text[], next_cursor text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from actors.list_people(
    auth.uid(), list_people.profession, list_people.search, list_people.speaks_kv,
    list_people.cursor);
end
$$;

revoke execute on function api.list_people(text, text, boolean, text)
from public, anon, authenticated;
grant execute on function api.list_people(text, text, boolean, text)
to authenticated, service_role;

-- 0012 profiles (K36): a member says who they are, once at sign-up (or skips)
-- and again whenever they like.

alter table actors.member_profiles
  add column setup_done_at timestamptz,
  -- A profile photo is a registered upload; cleanup never removes one in use.
  add constraint member_profiles_avatar_fk
    foreign key (avatar_media_id) references media.media (media_id) on delete set null;

-- Changes the caller's own profile. `patch` holds only the fields to change:
-- display_name, bio, place, languages (ISO codes), kv_level, avatar_media_id.
-- A null value clears a field, except the name, which can change but not go
-- blank. Any call, an empty patch included, finishes the sign-up step.
create function actors.update_my_profile(account uuid, patch jsonb)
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

revoke execute on function actors.update_my_profile(uuid, jsonb) from public, anon, authenticated;
grant execute on function actors.update_my_profile(uuid, jsonb) to service_role;

create function api.update_my_profile(patch jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform actors.update_my_profile(auth.uid(), update_my_profile.patch);
end
$$;

revoke execute on function api.update_my_profile(jsonb) from public, anon, authenticated;
grant execute on function api.update_my_profile(jsonb) to authenticated, service_role;

-- The caller's own member profile, with whether the sign-up step is done.
-- Empty for an account that may not take part (the actor is hidden).
create view api.my_profile with (security_invoker = true) as
select
  m.actor_id,
  m.display_name,
  m.avatar_media_id,
  m.bio,
  m.place,
  m.languages,
  m.kv_level,
  m.setup_done_at is not null as setup_done
from actors.member_profiles m
join actors.actors a on a.actor_id = m.actor_id
where a.account_id = (select auth.uid());

revoke all on api.my_profile from public, anon, authenticated;
grant select on api.my_profile to authenticated, service_role;

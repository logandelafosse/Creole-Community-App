-- 0032 creating a group (K56).
--
-- Who may start a group (groups.can_create_group): an admin; otherwise only an
-- account with no current sanction, and then either one that already owns an
-- active group or a member with at least groups.create_min_active_days active
-- days (identity.active_days: distinct days the app was opened, the default
-- for decision K57). A current sanction is what moderation already treats as
-- one: an active suspension, or a warning or suspension recent enough to put
-- the account in the `low` trust tier. The refusal comes back as a reason
-- code, with the days so far and the days needed, so the app can say it in
-- plain words.
--
-- create_group passes the name and description through moderation.admit
-- ('group'), which also rate-limits it. A held term still saves, as in a
-- profile: groups have no review queue yet. A name of only spaces, tabs or
-- line breaks is refused. The photo must be a group photo the caller uploaded. The
-- creator's member actor becomes the owner. group.created carries ids only.

insert into kernel.config (key, value) values
  ('groups.create_min_active_days', '30')
on conflict (key) do nothing;

-- Placeholders until Logan sets them (K40), like the limits in 0015.
insert into kernel.config (key, value) values
  ('moderation.limit_group_new', '{"count": 5, "period_seconds": 86400}'),
  ('moderation.limit_group_standard', '{"count": 10, "period_seconds": 86400}'),
  ('moderation.limit_group_low', '{"count": 2, "period_seconds": 86400}')
on conflict (key) do nothing;

create function groups.can_create_group(account uuid)
returns table (allowed boolean, reason text, active_days integer, required_days integer)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := groups.me(can_create_group.account);
  days integer := identity.active_days(can_create_group.account);
  needed integer := kernel.config_int('groups.create_min_active_days', 30);
  why text;
begin
  if identity.has_role(can_create_group.account, 'admin') then
    why := null;
  elsif moderation.trust_tier(can_create_group.account) = 'low'
     or exists (
       select from moderation.sanctions s
       where s.account_id = can_create_group.account and s.kind = 'suspension'
         and s.starts_at <= now() and s.until > now()) then
    why := 'sanctioned';
  elsif exists (
       select from groups.memberships m
       join groups.groups g on g.group_id = m.group_id
       where m.actor_id = me and m.role = 'owner' and g.state = 'active') then
    why := null;
  elsif days < needed then
    why := 'too_few_active_days';
  end if;
  return query select why is null, why, days, needed;
end
$$;

create function groups.create_group(
  account uuid, name text, description text, photo uuid, visibility text, join_policy text
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  clean_name text := btrim(create_group.name, E' \t\r\n');
  clean_description text := nullif(btrim(create_group.description, E' \t\r\n'), '');
  me uuid;
  why text;
  new_id uuid;
begin
  perform moderation.require(moderation.admit(
    'group', concat_ws(E'\n', clean_name, clean_description)));
  me := groups.me(create_group.account);

  select c.reason into why from groups.can_create_group(create_group.account) c;
  if why is not null then
    raise exception 'kv:%', why;
  end if;

  if create_group.photo is not null and not exists (
    select from media.media m
    where m.media_id = create_group.photo and m.owner_account_id = create_group.account
      and m.purpose = 'group') then
    raise exception 'kv:invalid';
  end if;

  insert into groups.groups as g (name, description, photo_media_id, visibility, join_policy)
  values (clean_name, clean_description, create_group.photo, create_group.visibility,
          create_group.join_policy)
  returning g.group_id into new_id;

  insert into groups.memberships (group_id, actor_id, role) values (new_id, me, 'owner');

  perform kernel.emit('group.created', jsonb_build_object('group_id', new_id, 'actor_id', me));
  return new_id;
exception
  when check_violation or not_null_violation then
    raise exception 'kv:invalid';
end
$$;

revoke execute on function
  groups.can_create_group(uuid), groups.create_group(uuid, text, text, uuid, text, text)
from public, anon, authenticated;
grant execute on function
  groups.can_create_group(uuid), groups.create_group(uuid, text, text, uuid, text, text)
to service_role;

-- api ---------------------------------------------------------------------------------

insert into kernel.write_rpcs (object) values
  ('api.create_group(text,text,uuid,text,text)'),
  ('groups.create_group(uuid,text,text,uuid,text,text)')
on conflict do nothing;

create function api.can_create_group()
returns table (allowed boolean, reason text, active_days integer, required_days integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from groups.can_create_group(auth.uid());
end
$$;

create function api.create_group(
  name text, description text default null, photo uuid default null,
  visibility text default 'public', join_policy text default 'open'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return groups.create_group(auth.uid(), create_group.name, create_group.description,
    create_group.photo, create_group.visibility, create_group.join_policy);
end
$$;

revoke execute on function
  api.can_create_group(), api.create_group(text, text, uuid, text, text)
from public, anon, authenticated;
grant execute on function
  api.can_create_group(), api.create_group(text, text, uuid, text, text)
to authenticated, service_role;

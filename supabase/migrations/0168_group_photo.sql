-- 0168 group photo: a group's organizers change or remove its photo.
--
-- Until now only the person starting a group could give it a photo (0032), and nobody could
-- change it afterward. api.set_group_photo does, for the owner and the organizers (Logan's
-- choice, 2026-12-29: "group creators and admins"). Everyone else gets kv:forbidden, an
-- organizer of another group and the app's own admins included.
--
-- * The photo is one the caller uploaded with purpose 'group', as in groups.create_group.
--   No photo removes the one there. The photo the group already has changes nothing, so a
--   call that is sent again after a lost answer is safe.
-- * The old photo stops showing at once (groups.photo_visible reads the group), and
--   media-cleanup removes its files, because no media.referrers column names it any more.
-- * A photo goes with the account that uploaded it: media.purge_account clears it from the
--   group, as it already does for the owner's.
-- * It passes admit as 'manage_group', like the other organizer actions. Uploads have their
--   own limit (0090). Event, ids only: group.photo_set.
--
-- Security summary: one new write RPC, executable by authenticated; no table, view, policy
-- or grant on data changes.

create function groups.set_group_photo(account uuid, "group" uuid, photo uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid;
begin
  perform moderation.require(moderation.admit('manage_group'));
  me := groups.me(set_group_photo.account);
  perform groups.require_organizer(set_group_photo.account, set_group_photo."group");

  -- The photo the group has may be another organizer's, so ask this first.
  if exists (
    select from groups.groups g
    where g.group_id = set_group_photo."group"
      and g.photo_media_id is not distinct from set_group_photo.photo) then
    return;
  end if;

  if set_group_photo.photo is not null and not exists (
    select from media.media m
    where m.media_id = set_group_photo.photo and m.owner_account_id = set_group_photo.account
      and m.purpose = 'group') then
    raise exception 'kv:invalid';
  end if;

  update groups.groups g
  set photo_media_id = set_group_photo.photo, updated_at = now()
  where g.group_id = set_group_photo."group";

  perform kernel.emit('group.photo_set', jsonb_build_object(
    'group_id', set_group_photo."group",
    'media_id', set_group_photo.photo,
    'by_actor_id', me));
end
$$;

revoke execute on function groups.set_group_photo(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function groups.set_group_photo(uuid, uuid, uuid) to service_role;

create function api.set_group_photo("group" uuid, photo uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform groups.set_group_photo(auth.uid(), set_group_photo."group", set_group_photo.photo);
end
$$;

revoke execute on function api.set_group_photo(uuid, uuid) from public, anon, authenticated;
grant execute on function api.set_group_photo(uuid, uuid) to authenticated, service_role;

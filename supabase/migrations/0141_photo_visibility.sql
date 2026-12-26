-- 0141 photo visibility: api.media_view lists a photo's record (its address, size and
-- shape) to the people who may see the photo, not to every member.
--
-- The app reads the view by id, for ids that other reads gave it. Those reads already
-- leave out what the viewer may not see; now the record follows the same rules:
--   own uploads     always, for a member who may take part (as before)
--   claim proof     its owner, moderators and admins (as before)
--   feedback        its owner only (as before)
--   profile photo   people who may see the profile, as in api.actor_view, and the places
--                   that show someone past a block: the viewer's own blocked and muted
--                   lists, an organizer's member and request lists, a direct conversation
--   group photo     every member, while the group is active: search shows private groups too
--   post photo      whoever may see a post that holds it (content.visible_to)
--   in a case       also whoever may open a moderation case that names the photo (0112)
--
-- media stays unaware of the modules above it: each one adds a policy of its own to
-- media.media, as content does for the posts bucket (0074). Policies add up, and a photo
-- no policy names shows to nobody but its owner.
--
-- Security summary: media_visible narrowed; five new select policies on media.media; three
-- new helpers (security definer, search_path pinned, executable by authenticated only)
-- that answer yes or no for auth.uid(); graph.has_blocked is for them, with no grants. No
-- Storage policy changes.

-- media --------------------------------------------------------------------------

alter policy media_visible on media.media
  using (
    (select identity.can_participate((select auth.uid())))
    and (
      owner_account_id = (select auth.uid())
      or (purpose = 'claim'
          and ((select identity.has_role((select auth.uid()), 'moderator'))
               or (select identity.has_role((select auth.uid()), 'admin'))))
    )
  );

-- graph -------------------------------------------------------------------------

-- True when `viewer` blocked `actor`, whatever the other way round. For this file's
-- definer function; no role is granted it.
create function graph.has_blocked(viewer uuid, actor uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select from graph.blocks k
    where k.blocker_actor_id = has_blocked.viewer and k.blocked_actor_id = has_blocked.actor)
$$;
revoke all on function graph.has_blocked(uuid, uuid) from public, anon;

-- moderation --------------------------------------------------------------------

-- moderation.may_see_case_photo (0112) also decides who opens the file in Storage.
create policy media_case_photos on media.media
  for select to authenticated
  using (purpose in ('post', 'avatar')
         and (select identity.can_participate((select auth.uid())))
         and moderation.may_see_case_photo(media_id));

-- groups ------------------------------------------------------------------------

-- Whose photo is it, and which group has it: for the two helpers below.
create index member_profiles_avatar on actors.member_profiles (avatar_media_id)
  where avatar_media_id is not null;
create index groups_photo on groups.groups (photo_media_id) where photo_media_id is not null;

-- True when the caller may see the member whose profile photo this is. The profile's own
-- rule first (api.actor_view), then the lists that show a member past a block. A hidden
-- profile's photo shows only in the list of people the caller blocked.
create function groups.avatar_visible(media uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select from actors.member_profiles p
    join actors.actors a on a.actor_id = p.actor_id and a.status = 'active'
    cross join (select auth.uid() as account, actors.actor_of(auth.uid()) as actor_id) me
    where p.avatar_media_id = avatar_visible.media
      and me.actor_id is not null
      and (
        graph.has_blocked(me.actor_id, a.actor_id)
        or (
          not moderation.is_hidden('profile', a.actor_id)
          and (
            not graph.blocked_between(me.actor_id, a.actor_id)
            or graph.sees_past_block(me.account, a.actor_id)
            or graph.hides(me.actor_id, a.actor_id)
            or exists (
              select from groups.memberships mine
              join groups.groups g on g.group_id = mine.group_id and g.state = 'active'
              where mine.actor_id = me.actor_id and mine.role in ('organizer', 'owner')
                and (exists (select from groups.memberships m
                             where m.group_id = g.group_id and m.actor_id = a.actor_id)
                     or exists (select from groups.join_requests r
                                where r.group_id = g.group_id and r.actor_id = a.actor_id
                                  and r.state = 'pending')))
          )
        )
      ))
$$;

-- True when an active group has this photo.
create function groups.photo_visible(media uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select from groups.groups g
    where g.photo_media_id = photo_visible.media and g.state = 'active')
$$;

revoke all on function groups.avatar_visible(uuid), groups.photo_visible(uuid) from public, anon;
grant execute on function groups.avatar_visible(uuid), groups.photo_visible(uuid)
  to authenticated;

create policy media_member_photos on media.media
  for select to authenticated
  using (purpose = 'avatar'
         and (select identity.can_participate((select auth.uid())))
         and groups.avatar_visible(media_id));

create policy media_group_photos on media.media
  for select to authenticated
  using (purpose = 'group'
         and (select identity.can_participate((select auth.uid())))
         and groups.photo_visible(media_id));

-- messaging ----------------------------------------------------------------------

-- True when this is the profile photo of someone the caller has a direct conversation
-- with. messaging.list_conversations keeps naming them after a block, on either side, and
-- never names a hidden profile.
create function messaging.avatar_visible(media uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select from actors.member_profiles p
    join actors.actors a on a.actor_id = p.actor_id and a.status = 'active'
    cross join (select actors.actor_of(auth.uid()) as actor_id) me
    join messaging.conversations c
      on c.kind = 'direct'
     and c.direct_pair = array[least(me.actor_id, p.actor_id), greatest(me.actor_id, p.actor_id)]
    join messaging.participants mine
      on mine.conversation_id = c.conversation_id and mine.actor_id = me.actor_id
     and mine.left_at is null
    where p.avatar_media_id = avatar_visible.media
      and not moderation.is_hidden('profile', p.actor_id))
$$;
revoke all on function messaging.avatar_visible(uuid) from public, anon;
grant execute on function messaging.avatar_visible(uuid) to authenticated;

create policy media_conversation_photos on media.media
  for select to authenticated
  using (purpose = 'avatar'
         and (select identity.can_participate((select auth.uid())))
         and messaging.avatar_visible(media_id));

-- content ------------------------------------------------------------------------

-- content.post_photo_visible (0074) also decides who opens the file in Storage.
create policy media_post_photos on media.media
  for select to authenticated
  using (purpose = 'post'
         and (select identity.can_participate((select auth.uid())))
         and content.post_photo_visible(media_id));

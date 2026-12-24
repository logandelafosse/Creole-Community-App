-- 0093 a block hides the profile in the database too.
--
-- 0017 made a profile unavailable when there is a block either way, the same as for an
-- account that left, but only the counts and lists kept to it. api.actor_view still gave
-- the name, picture and bio to a person its owner had blocked; the app just didn't show
-- them. The view now leaves out a profile with a block either way.
--
-- A mute changes nothing here: a muted person's profile stays readable, so the caller can
-- find it to unmute. A page's managers keep reading it to edit it, as when it is hidden,
-- even if one blocked it before becoming a manager. People find whom they blocked through api.my_blocked. A caller with no
-- account (the server) sees every active profile, as before.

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
  p.claimed
from actors.actors a
left join actors.member_profiles m on m.actor_id = a.actor_id
left join actors.pages p on p.actor_id = a.actor_id
where a.status = 'active'
  and (
    (not moderation.is_hidden('profile', a.actor_id)
     and not graph.blocked_between(actors.actor_of((select auth.uid())), a.actor_id))
    or ((select auth.uid()) is not null and a.account_id = (select auth.uid()))
    or ((select auth.uid()) is not null
        and a.actor_id in (select r.page_actor_id from actors.page_roles r
                           where r.account_id = (select auth.uid())))
  );

-- 0123 a hidden or leaving profile is masked everywhere its name or lists show.
--
-- A moderator hides a profile (moderation.hidden_subjects, 'profile'), or its account is
-- suspended or waits for deletion (the actor is not active). Most reads leave such a person
-- out or give no name (105_hidden_profiles.test.sql). The rest do so from here:
--
-- * api.followers, api.following and api.follow_counts give nothing about such a person, as
--   api.actor_view does. They still see their own.
-- * api.my_blocked gives a hidden person's row without a name or picture, as api.my_muted
--   does, so they can still be unblocked.
-- * A push about something a hidden person did carries no name; the text says "Someone", as
--   the notice in the app does.
--
-- And a hidden member sees their own comments and likes, counted for them alone, as they
-- see their own posts. For others nothing changes: those comments and likes stay out.
--
-- The functions are written out from their newest versions (0013, 0017, 0020, 0040, 0069,
-- 0100); the grants stay.

-- Follow lists and the Blocked list ------------------------------------------------------

create or replace function graph.list_follows(
  account uuid,
  actor uuid,
  direction text,
  cursor_at timestamptz default null,
  cursor_id uuid default null,
  page_size integer default 30
)
returns table (
  actor_id uuid,
  kind text,
  name text,
  avatar_media_id uuid,
  followed_at timestamptz
)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := graph.me(list_follows.account);
begin
  if list_follows.direction not in ('followers', 'following')
     or list_follows.page_size not between 1 and 100
     or (list_follows.cursor_at is null) <> (list_follows.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;
  if list_follows.actor <> me and graph.blocked_between(me, list_follows.actor)
     and not graph.sees_past_block(list_follows.account, list_follows.actor) then
    return;
  end if;
  if not exists (
    select from actors.actors a
    where a.actor_id = list_follows.actor and a.status = 'active'
  ) then
    return;
  end if;

  return query
  select a.actor_id, a.kind, coalesce(m.display_name, p.name), m.avatar_media_id, f.created_at
  from graph.follows f
  join actors.actors a on a.actor_id = case list_follows.direction
    when 'followers' then f.follower_actor_id else f.followee_actor_id end
  left join actors.member_profiles m on m.actor_id = a.actor_id
  left join actors.pages p on p.actor_id = a.actor_id
  where case list_follows.direction
          when 'followers' then f.followee_actor_id else f.follower_actor_id end
        = list_follows.actor
    and a.status = 'active'
    and (a.actor_id = me or not graph.hidden_between(me, a.actor_id))
    and (list_follows.cursor_at is null
         or (f.created_at, a.actor_id) < (list_follows.cursor_at, list_follows.cursor_id))
  order by f.created_at desc, a.actor_id desc
  limit list_follows.page_size;
end
$$;

create or replace function api.followers(
  actor uuid, cursor_at timestamptz default null, cursor_id uuid default null,
  page_size integer default 30
)
returns table (
  actor_id uuid, kind text, name text, avatar_media_id uuid, followed_at timestamptz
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
  perform identity.require_participant(auth.uid());
  return query
  select l.actor_id, l.kind,
    case when h.hidden then null else l.name end,
    case when h.hidden then null else l.avatar_media_id end,
    l.followed_at
  from graph.list_follows(
    auth.uid(), followers.actor, 'followers', followers.cursor_at, followers.cursor_id,
    followers.page_size) l
  cross join lateral (
    select moderation.profile_hidden_from(auth.uid(), l.actor_id) as hidden) h
  where not moderation.profile_hidden_from(auth.uid(), followers.actor);
end
$$;

create or replace function api.following(
  actor uuid, cursor_at timestamptz default null, cursor_id uuid default null,
  page_size integer default 30
)
returns table (
  actor_id uuid, kind text, name text, avatar_media_id uuid, followed_at timestamptz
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
  perform identity.require_participant(auth.uid());
  return query
  select l.actor_id, l.kind,
    case when h.hidden then null else l.name end,
    case when h.hidden then null else l.avatar_media_id end,
    l.followed_at
  from graph.list_follows(
    auth.uid(), following.actor, 'following', following.cursor_at, following.cursor_id,
    following.page_size) l
  cross join lateral (
    select moderation.profile_hidden_from(auth.uid(), l.actor_id) as hidden) h
  where not moderation.profile_hidden_from(auth.uid(), following.actor);
end
$$;

create or replace function api.follow_counts(actor uuid)
returns table (followers integer, following integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform identity.require_participant(auth.uid());
  return query select * from graph.follow_counts(auth.uid(), follow_counts.actor)
  where not moderation.profile_hidden_from(auth.uid(), follow_counts.actor);
end
$$;

create or replace function api.my_blocked()
returns table (actor_id uuid, kind text, name text, avatar_media_id uuid, blocked_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query
  select b.actor_id, b.kind,
    case when h.hidden then null else b.name end,
    case when h.hidden then null else b.avatar_media_id end,
    b.blocked_at
  from graph.my_blocked(auth.uid()) b
  cross join lateral (
    select moderation.profile_hidden_from(auth.uid(), b.actor_id) as hidden) h;
end
$$;

-- A hidden member's own comments and likes ------------------------------------------------

create or replace function content.comment_visible_to(viewer uuid, c content.comments)
returns boolean
language sql
stable
set search_path = ''
as $$
  select ((c).state = 'published'
          or ((c).state = 'held' and (c).account_id = comment_visible_to.viewer))
    and exists (
      select from actors.actors a
      where a.actor_id = (c).author_actor_id and a.status = 'active')
    and (not coalesce(
           graph.hidden_between(actors.actor_of(comment_visible_to.viewer), (c).author_actor_id),
           true)
         or groups.sees_past_block(
           comment_visible_to.viewer, (c).author_actor_id,
           (select p.group_id from content.posts p where p.post_id = (c).post_id)))
    and not moderation.is_hidden('comment', (c).comment_id)
    and ((c).account_id = comment_visible_to.viewer
         or not moderation.is_hidden('profile', (c).author_actor_id))
    and exists (
      select from content.posts p
      where p.post_id = (c).post_id and content.visible_to(comment_visible_to.viewer, p))
$$;

create or replace function content.visible_comment_count(viewer uuid, post uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  with c as materialized (
    select c.author_actor_id, c.account_id = visible_comment_count.viewer as mine, count(*) as n
    from content.comments c
    where c.post_id = visible_comment_count.post
      and (c.state = 'published'
           or (c.state = 'held' and c.account_id = visible_comment_count.viewer))
      and not exists (
        select from moderation.hidden_subjects h
        where h.subject_type = 'comment' and h.subject_id = c.comment_id)
    group by 1, 2
  )
  select coalesce(sum(c.n) filter (
           where exists (
               select from actors.actors a
               where a.actor_id = c.author_actor_id and a.status = 'active')
             and (not coalesce(graph.hidden_between(
                    (select actors.actor_of(visible_comment_count.viewer)), c.author_actor_id), true)
                  or groups.sees_past_block(
                    visible_comment_count.viewer, c.author_actor_id,
                    (select p.group_id from content.posts p
                     where p.post_id = visible_comment_count.post)))
             and (coalesce(c.mine, false)
                  or not moderation.is_hidden('profile', c.author_actor_id))), 0)::integer
  from c
  where exists (
      select from content.posts p
      where p.post_id = visible_comment_count.post
        and content.visible_to(visible_comment_count.viewer, p))
$$;

create or replace function content.reaction_summary(viewer uuid, target_type text, target_id uuid)
returns table (counts jsonb, mine text)
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(s.kind, s.n), '{}'::jsonb), max(s.mine)
  from (
    select r.kind, count(*)::integer as n,
      max(r.kind) filter (where r.actor_id = actors.actor_of(reaction_summary.viewer)) as mine
    from content.reactions r
    join actors.actors a on a.actor_id = r.actor_id and a.status = 'active'
    where r.target_type = reaction_summary.target_type and r.target_id = reaction_summary.target_id
      and not coalesce(
        graph.hidden_between(actors.actor_of(reaction_summary.viewer), r.actor_id), true)
      and (r.actor_id = actors.actor_of(reaction_summary.viewer)
           or not moderation.is_hidden('profile', r.actor_id))
    group by r.kind
  ) s
$$;

-- Pushes ---------------------------------------------------------------------------------

create or replace function notifications.push_claim()
returns table (
  notification_id uuid, queued_at timestamptz, type text, lang text, tokens text[],
  params jsonb, data jsonb, lease uuid
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  claim_token uuid := gen_random_uuid();
begin
  delete from notifications.push_queue q
  using notifications.notifications n
  where n.notification_id = q.notification_id
    and (not identity.can_participate(n.recipient_account_id)
         or not notifications.is_on(n.recipient_account_id, n.type)
         or not exists (select from notifications.push_tokens t
                        where t.account_id = n.recipient_account_id)
         or graph.hidden_between(actors.actor_of(n.recipient_account_id), n.actor_id) is true
         or (n.subject_type = 'group' and not exists (
               select from groups.groups g
               where g.group_id = n.subject_id and g.state = 'active'))
         or q.queued_at < now() - make_interval(
               mins => kernel.config_int('notifications.push_max_age_minutes', 60)));

  return query
  with due as (
    select q.notification_id
    from notifications.push_queue q
    where q.leased_until is null or q.leased_until < now()
    order by q.queued_at
    limit kernel.config_int('notifications.push_batch', 200)
    for update skip locked
  ),
  taken as (
    update notifications.push_queue q
    set leased_until = now() + make_interval(
        secs => kernel.config_int('notifications.push_lease_seconds', 120)),
      lease_token = claim_token
    from due
    where q.notification_id = due.notification_id
    returning q.notification_id, q.queued_at
  )
  select n.notification_id, taken.queued_at, n.type, a.ui_language,
    array(select t.token from notifications.push_tokens t
          where t.account_id = n.recipient_account_id order by t.token),
    jsonb_strip_nulls(jsonb_build_object(
      'name', (select coalesce(m.display_name, p.name)
               from actors.actors x
               left join actors.member_profiles m on m.actor_id = x.actor_id
               left join actors.pages p on p.actor_id = x.actor_id
               where x.actor_id = n.actor_id and x.status = 'active'
                 and not moderation.profile_hidden_from(n.recipient_account_id, x.actor_id)),
      'group', case when n.subject_type = 'group' then
        (select g.name from groups.groups g
         where g.group_id = n.subject_id and g.state = 'active') end)),
    jsonb_strip_nulls(jsonb_build_object(
      'notification_id', n.notification_id, 'type', n.type,
      'subject_type', n.subject_type, 'subject_id', n.subject_id, 'actor_id', n.actor_id)),
    claim_token
  from taken
  join notifications.notifications n on n.notification_id = taken.notification_id
  join identity.accounts a on a.account_id = n.recipient_account_id
  order by taken.queued_at;
end
$$;

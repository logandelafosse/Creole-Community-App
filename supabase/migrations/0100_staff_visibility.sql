-- 0100 moderators, admins and organizers still see members who block them.
--
-- A block hides the two people from each other. When the person blocked looks after the
-- community, that also took the member out of their feed, their member list and the profile
-- view, while everyone else still saw them. From here, a block made by the author does not
-- hide the author from
--
-- * moderators and admins: posts, comments, member lists, and the profile with its posts,
--   counts, follows and groups;
-- * the organizers of a group, in that group only: posts and comments there, and the member
--   list. The profile itself stays unavailable to them, because it is not part of a group.
--
-- Everything else about a block stays. The person who blocked sees nothing of the staff
-- member. A block or a mute that the staff member made still hides. Messages, follows,
-- comments on each other's posts and notifications stay stopped both ways. Only someone who
-- may take part now counts: not a former moderator, nor one who is suspended. And nothing
-- else about seeing changes: a private group is still for its members, and hidden, held and
-- deleted content stays so.
--
-- One rule, in two functions: graph.sees_past_block for the whole community, and
-- groups.sees_past_block, which adds a group's organizers. The checks below ask them only
-- after a block or mute was found, so reading for everyone else costs the same.

-- The rule ------------------------------------------------------------------------------

-- Whether `viewer` (an actor) blocks or mutes `actor`. For the two functions below only: it
-- does not check who asks, so members can't call it.
create function graph.hides(viewer uuid, actor uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select from graph.blocks k
                 where k.blocker_actor_id = hides.viewer and k.blocked_actor_id = hides.actor)
      or exists (select from graph.mutes m
                 where m.muter_actor_id = hides.viewer and m.muted_actor_id = hides.actor)
$$;

-- Whether either of two actors blocks the other, whoever asks: graph.blocked_between answers
-- only about the caller's own actors. For other modules' functions, not for members.
create function graph.any_block_between(a uuid, b uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select from graph.blocks k
    where (k.blocker_actor_id = any_block_between.a and k.blocked_actor_id = any_block_between.b)
       or (k.blocker_actor_id = any_block_between.b and k.blocked_actor_id = any_block_between.a))
$$;

-- Whether `viewer` (an account) sees `actor` even if the actor blocks them: a moderator or
-- admin who may take part now and has not blocked or muted the actor. Answers only about
-- the caller.
create function graph.sees_past_block(viewer uuid, actor uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (auth.uid() is null or auth.uid() = sees_past_block.viewer)
    and (identity.has_role(sees_past_block.viewer, 'moderator')
         or identity.has_role(sees_past_block.viewer, 'admin'))
    and identity.can_participate(sees_past_block.viewer)
    and not graph.hides(actors.actor_of(sees_past_block.viewer), sees_past_block.actor)
$$;

-- The same inside a group (null: outside groups), where its organizers count too.
create function groups.sees_past_block(viewer uuid, actor uuid, "group" uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select graph.sees_past_block(sees_past_block.viewer, sees_past_block.actor)
    or (sees_past_block."group" is not null
        and groups.is_organizer(sees_past_block.viewer, sees_past_block."group")
        and identity.can_participate(sees_past_block.viewer)
        and not graph.hides(actors.actor_of(sees_past_block.viewer), sees_past_block.actor))
$$;

-- The post and comment policies and api.actor_view call these as the member.
revoke all on function
  graph.hides(uuid, uuid), graph.any_block_between(uuid, uuid),
  graph.sees_past_block(uuid, uuid), groups.sees_past_block(uuid, uuid, uuid)
from public, anon, authenticated;
grant execute on function
  graph.hides(uuid, uuid), graph.any_block_between(uuid, uuid)
to service_role;
grant execute on function
  graph.sees_past_block(uuid, uuid), groups.sees_past_block(uuid, uuid, uuid)
to authenticated, service_role;

-- Posts and comments --------------------------------------------------------------------

-- As 0019, but for the author's block.
create or replace function content.visible_to(viewer uuid, post content.posts)
returns boolean
language sql
stable
set search_path = ''
as $$
  select identity.can_participate(visible_to.viewer)
    and ((post).state = 'published'
         or ((post).state = 'held' and (post).account_id = visible_to.viewer))
    and exists (
      select from actors.actors a
      where a.actor_id = (post).author_actor_id and a.status = 'active')
    and (not coalesce(
           graph.hidden_between(actors.actor_of(visible_to.viewer), (post).author_actor_id), true)
         or groups.sees_past_block(
           visible_to.viewer, (post).author_actor_id, (post).group_id))
    and not moderation.is_hidden('post', (post).post_id)
    and ((post).group_id is null or groups.can_view(visible_to.viewer, (post).group_id))
$$;

-- As 0020, but for the author's block.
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
    and not moderation.is_hidden('profile', (c).author_actor_id)
    and exists (
      select from content.posts p
      where p.post_id = (c).post_id and content.visible_to(comment_visible_to.viewer, p))
$$;

-- As 0073, but for the author's block, so the count matches the comments shown.
create or replace function content.visible_comment_count(viewer uuid, post uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  with c as materialized (
    select c.author_actor_id, count(*) as n
    from content.comments c
    where c.post_id = visible_comment_count.post
      and (c.state = 'published'
           or (c.state = 'held' and c.account_id = visible_comment_count.viewer))
      and not exists (
        select from moderation.hidden_subjects h
        where h.subject_type = 'comment' and h.subject_id = c.comment_id)
    group by c.author_actor_id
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
             and not moderation.is_hidden('profile', c.author_actor_id)), 0)::integer
  from c
  where exists (
      select from content.posts p
      where p.post_id = visible_comment_count.post
        and content.visible_to(visible_comment_count.viewer, p))
$$;

-- Commenting ----------------------------------------------------------------------------

-- As 0023. The post is now open to staff whom its author blocks, so the block is asked for
-- the account as well as for the actor it comments as: they can't answer it as a page either.
create or replace function content.add_comment(account uuid, acting_as uuid, post uuid, body text)
returns table (comment_id uuid, state text, reason text)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  clean text := nullif(btrim(add_comment.body), '');
  gate moderation.admission;
  new_state text;
  post_account uuid;
  post_actor uuid;
  new_id uuid;
begin
  gate := moderation.admit('comment', clean);
  new_state := case when moderation.require(gate) = 'hold' then 'held' else 'published' end;

  if not coalesce(actors.can_act_as(add_comment.account, add_comment.acting_as), false) then
    raise exception 'kv:forbidden';
  end if;
  select p.account_id, p.author_actor_id into post_account, post_actor
  from content.posts p where p.post_id = add_comment.post;
  if not content.target_open_to(add_comment.account, 'post', add_comment.post)
     or coalesce(graph.hidden_between(actors.actor_of(add_comment.account), post_actor), false)
     or coalesce(graph.hidden_between(add_comment.acting_as, post_actor), false) then
    raise exception 'kv:not_found';
  end if;
  if clean is null then
    raise exception 'kv:invalid';
  end if;

  insert into content.comments as c
    (post_id, author_actor_id, account_id, text, state, hold_reason)
  values (add_comment.post, add_comment.acting_as, add_comment.account, clean, new_state,
          case when new_state = 'held' then gate.reason_code end)
  returning c.comment_id into new_id;

  perform kernel.emit('comment.created', jsonb_build_object(
    'comment_id', new_id, 'post_id', add_comment.post,
    'author_actor_id', add_comment.acting_as, 'state', new_state,
    'recipients', case
      when new_state = 'published' and post_account is not null
           and post_account <> add_comment.account
        then jsonb_build_array(jsonb_build_object('account', post_account, 'role', 'post_author'))
      else '[]'::jsonb
    end));

  return query select new_id, new_state,
    case when new_state = 'held' then gate.reason_code end;
exception
  when check_violation or not_null_violation then
    raise exception 'kv:invalid';
end
$$;

-- As 0092, with the same check on the account: a held comment that passes its screening tells
-- the post's author only while neither the account nor the page and the author are hidden from
-- each other. When a moderator releases it, graph.hidden_between has no answer about the two,
-- so a block between them is asked for as well.
create or replace function content.release_comment(comment uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  c content.comments;
  post_account uuid;
  post_actor uuid;
begin
  update content.comments x set state = 'published', hold_reason = null
  where x.comment_id = release_comment.comment and x.state = 'held'
  returning x.* into c;
  if not found then
    return false;
  end if;
  select p.account_id, p.author_actor_id into post_account, post_actor
  from content.posts p where p.post_id = c.post_id;
  perform kernel.emit('comment.created', jsonb_build_object(
    'comment_id', c.comment_id, 'post_id', c.post_id,
    'author_actor_id', c.author_actor_id, 'state', 'published',
    'recipients', case
      when post_account is not null and post_account <> c.account_id
           and content.target_open_to(c.account_id, 'post', c.post_id)
           and not coalesce(
             graph.hidden_between(actors.actor_of(c.account_id), post_actor), true)
           and not coalesce(graph.hidden_between(c.author_actor_id, post_actor), true)
           and not graph.any_block_between(actors.actor_of(c.account_id), post_actor)
           and not graph.any_block_between(c.author_actor_id, post_actor)
        then jsonb_build_array(jsonb_build_object('account', post_account, 'role', 'post_author'))
      else '[]'::jsonb
    end));
  return true;
end
$$;

-- Member lists --------------------------------------------------------------------------

-- As 0031, but for the member's block.
create or replace function groups.group_members(
  account uuid,
  "group" uuid,
  cursor_at timestamptz default null,
  cursor_id uuid default null,
  page_size integer default 30
)
returns table (
  actor_id uuid,
  kind text,
  name text,
  avatar_media_id uuid,
  hidden boolean,
  role text,
  joined_at timestamptz
)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := groups.me(group_members.account);
begin
  if group_members.page_size is null or group_members.page_size not between 1 and 100
     or (group_members.cursor_at is null) <> (group_members.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;
  if not exists (
    select from groups.groups g where g.group_id = group_members."group" and g.state = 'active'
  ) then
    raise exception 'kv:not_found';
  end if;
  if not exists (
    select from groups.memberships m where m.group_id = group_members."group" and m.actor_id = me
  ) then
    raise exception 'kv:forbidden';
  end if;

  return query
  select a.actor_id, a.kind,
         case when not h.hidden then coalesce(p.display_name, pg.name) end,
         case when not h.hidden then p.avatar_media_id end,
         h.hidden, m.role, m.joined_at
  from groups.memberships m
  join actors.actors a on a.actor_id = m.actor_id
  left join actors.member_profiles p on p.actor_id = a.actor_id
  left join actors.pages pg on pg.actor_id = a.actor_id
  cross join lateral (
    select moderation.is_hidden('profile', a.actor_id)
      and a.account_id is distinct from group_members.account
      and not exists (select from actors.page_roles r
                      where r.page_actor_id = a.actor_id
                        and r.account_id = group_members.account) as hidden
  ) h
  where m.group_id = group_members."group"
    and a.status = 'active'
    and (a.actor_id = me or not graph.hidden_between(me, a.actor_id)
         or groups.sees_past_block(group_members.account, a.actor_id, group_members."group"))
    and (group_members.cursor_at is null
         or (m.joined_at, m.actor_id) > (group_members.cursor_at, group_members.cursor_id))
  order by m.joined_at, m.actor_id
  limit group_members.page_size;
end
$$;

-- The profile, for moderators and admins -------------------------------------------------

-- As 0093, but for the owner's block.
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
     and (not graph.blocked_between(actors.actor_of((select auth.uid())), a.actor_id)
          or graph.sees_past_block((select auth.uid()), a.actor_id)))
    or ((select auth.uid()) is not null and a.account_id = (select auth.uid()))
    or ((select auth.uid()) is not null
        and a.actor_id in (select r.page_actor_id from actors.page_roles r
                           where r.account_id = (select auth.uid())))
  );

-- As 0017, but for the owner's block.
create or replace function graph.follow_counts(account uuid, actor uuid)
returns table (followers integer, following integer)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := graph.me(follow_counts.account);
begin
  if follow_counts.actor <> me and graph.blocked_between(me, follow_counts.actor)
     and not graph.sees_past_block(follow_counts.account, follow_counts.actor) then
    return;
  end if;
  if not exists (
    select from actors.actors a
    where a.actor_id = follow_counts.actor and a.status = 'active'
  ) then
    return;
  end if;

  return query
  select
    (select count(*)::integer
     from graph.follows f
     join actors.actors a on a.actor_id = f.follower_actor_id
     where f.followee_actor_id = follow_counts.actor
       and a.status = 'active'
       and (a.actor_id = me or not graph.hidden_between(me, a.actor_id))),
    (select count(*)::integer
     from graph.follows f
     join actors.actors a on a.actor_id = f.followee_actor_id
     where f.follower_actor_id = follow_counts.actor
       and a.status = 'active'
       and (a.actor_id = me or not graph.hidden_between(me, a.actor_id)));
end
$$;

-- As 0017, but for the owner's block.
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

-- As 0031, but for the owner's block.
create or replace function groups.actor_groups(account uuid, actor uuid)
returns table (
  group_id uuid,
  name text,
  description text,
  photo_media_id uuid,
  visibility text,
  join_policy text,
  member_count integer,
  my_role text
)
language plpgsql
stable
set search_path = ''
as $$
declare
  me uuid := groups.me(actor_groups.account);
begin
  if not exists (
    select from actors.actors a
    where a.actor_id = actor_groups.actor and a.status = 'active'
      and (not moderation.is_hidden('profile', a.actor_id)
           or coalesce(a.account_id = actor_groups.account, false)
           or exists (select from actors.page_roles r
                      where r.page_actor_id = a.actor_id and r.account_id = actor_groups.account))
  ) or (actor_groups.actor <> me and graph.blocked_between(me, actor_groups.actor)
        and not graph.sees_past_block(actor_groups.account, actor_groups.actor)) then
    return;
  end if;

  return query
  select g.group_id, g.name, g.description, g.photo_media_id, g.visibility, g.join_policy,
         groups.member_count(g.group_id), mine.role
  from groups.memberships theirs
  join groups.groups g on g.group_id = theirs.group_id
  left join groups.memberships mine on mine.group_id = g.group_id and mine.actor_id = me
  where theirs.actor_id = actor_groups.actor
    and g.state = 'active'
    and (g.visibility = 'public' or mine.actor_id is not null)
  order by kernel.normalize(g.name), g.group_id
  limit 100;
end
$$;

-- As 0095, but for the owner's block on their profile's posts.
create or replace function feed.get_timeline(account uuid, kind text, id uuid, cursor text)
returns table (
  post_id uuid, author_actor_id uuid, author_kind text, author_name text,
  author_avatar_media_id uuid, author_hidden boolean, text text, photo_media_ids uuid[],
  link_url text, group_id uuid, content_language text, state text, subject_type text,
  subject_id uuid, subject_preview jsonb,
  created_at timestamptz, edited_at timestamptz, mine boolean, comment_count integer,
  reaction_counts jsonb, my_reaction text, next_cursor text, link_title text
)
language plpgsql
stable
set search_path = ''
set jit = off
as $$
#variable_conflict use_column
declare
  page_size constant integer := 20;
  before_at timestamptz := 'infinity';
  before_id uuid := 'ffffffff-ffff-ffff-ffff-ffffffffffff';
  cap integer;
  followees uuid[];
  joined uuid[];
  ids uuid[];
  more boolean;
begin
  perform identity.require_participant(get_timeline.account);
  if get_timeline.account is distinct from auth.uid() then
    raise exception 'kv:forbidden';
  end if;
  if get_timeline.kind is null
     or get_timeline.kind not in ('everyone', 'following', 'group', 'actor')
     or (get_timeline.kind in ('everyone', 'following')) <> (get_timeline.id is null) then
    raise exception 'kv:invalid';
  end if;
  if get_timeline.cursor is not null then
    select c.at, c.id into before_at, before_id from feed.decode_cursor(get_timeline.cursor) c;
  end if;

  -- One more than a page, to tell whether another page follows.
  if get_timeline.kind = 'everyone' then
    cap := greatest(kernel.config_int('feed.source_daily_cap', 3), 0);
    ids := array(select e.post_id from feed.everyone(before_at, before_id, page_size + 1, cap) e);
  elsif get_timeline.kind = 'following' then
    followees := array(select graph.followee_ids(get_timeline.account));
    joined := array(select groups.member_group_ids(get_timeline.account));
    ids := array(select f.post_id
                 from feed.following(followees, joined, actors.actor_of(get_timeline.account),
                                     before_at, before_id, page_size + 1) f);
  elsif get_timeline.kind = 'group' then
    if not exists (
      select from groups.groups g where g.group_id = get_timeline.id and g.state = 'active'
    ) then
      raise exception 'kv:not_found';
    elsif not groups.can_view(get_timeline.account, get_timeline.id) then
      raise exception 'kv:private_group';
    end if;
    ids := array(select g.post_id
                 from feed.group_posts(get_timeline.id, before_at, before_id, page_size + 1) g);
  else
    if not exists (
      select from actors.actors a where a.actor_id = get_timeline.id and a.status = 'active'
    ) or (graph.blocked_between(actors.actor_of(get_timeline.account), get_timeline.id)
          and not graph.sees_past_block(get_timeline.account, get_timeline.id)) then
      raise exception 'kv:not_found';
    end if;
    ids := array(select a.post_id
                 from feed.actor_posts(get_timeline.id, before_at, before_id, page_size + 1) a);
  end if;
  more := cardinality(ids) > page_size;
  ids := ids[1:page_size];

  return query
  select p.post_id, p.author_actor_id, a.kind, a.name, a.avatar_media_id, a.hidden, p.text,
    p.photo_media_ids, p.link_url, p.group_id, p.content_language,
    p.state, p.subject_type, p.subject_id, p.subject_preview, p.created_at, p.edited_at,
    r.account_id is not distinct from get_timeline.account, n.comment_count,
    n.reaction_counts, n.my_reaction,
    case when more and u.ord = page_size then feed.encode_cursor(p.created_at, p.post_id) end,
    content.link_title(p.link_url)
  from unnest(ids) with ordinality u (post_id, ord)
  join content.posts_visible p on p.post_id = u.post_id
  join content.posts r on r.post_id = p.post_id
  cross join lateral content.author_card(p.author_actor_id, get_timeline.account) a
  left join lateral content.post_counts(get_timeline.account, p.post_id) n on true
  order by u.ord;
end
$$;

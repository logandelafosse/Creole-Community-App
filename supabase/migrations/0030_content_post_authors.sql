-- 0030 authors on the post screen (K54).
--
-- get_post, list_comments and get_timeline carry each author's kind, name,
-- picture and author_hidden, so the post screen needs no second read of
-- actor_view and a screen can tell a hidden profile from a member who set no
-- name (both have a null name). A profile a moderator has hidden keeps its
-- kind but loses its name and picture, and author_hidden is true; the post
-- still shows. The account behind the profile, and a manager of a hidden
-- page, see it as not hidden, as actor_view shows it to them. (A hidden
-- profile's comments are already left out by content.comment_visible_to.)
--
-- actor_view now leaves out hidden profiles too, except for the account
-- behind them: a member sees their own hidden profile and a manager their
-- hidden page; anyone else gets no row, which the profile screen shows as
-- unavailable. The functions keep their arguments and grants; get_timeline
-- is recreated from 0028 with only its author columns changed; none is a
-- write RPC.

-- An actor's card as the account `viewer` sees it: no name or picture, and
-- hidden true, once its profile is hidden, unless the viewer is the account
-- behind it or manages the page. Callers check the actor's post or comment is
-- visible first.
create function content.author_card(actor uuid, viewer uuid)
returns table (kind text, name text, avatar_media_id uuid, hidden boolean)
language sql
stable
set search_path = ''
as $$
  select a.kind,
    case when not h.hidden then coalesce(m.display_name, p.name) end,
    case when not h.hidden then m.avatar_media_id end,
    h.hidden
  from actors.actors a
  cross join lateral (
    select moderation.is_hidden('profile', a.actor_id)
      and not (author_card.viewer is not null and (
        coalesce(a.account_id = author_card.viewer, false)
        or exists (
          select from actors.page_roles r
          where r.page_actor_id = a.actor_id and r.account_id = author_card.viewer)))
      as hidden) h
  left join actors.member_profiles m on m.actor_id = a.actor_id
  left join actors.pages p on p.actor_id = a.actor_id
  where a.actor_id = author_card.actor
$$;

revoke execute on function content.author_card(uuid, uuid) from public, anon, authenticated;
grant execute on function content.author_card(uuid, uuid) to service_role;

-- api ---------------------------------------------------------------------------------

drop function api.get_post(uuid);
create function api.get_post(post uuid)
returns table (
  post_id uuid, author_actor_id uuid, author_kind text, author_name text,
  author_avatar_media_id uuid, author_hidden boolean, text text, photo_media_ids uuid[],
  link_url text, group_id uuid, content_language text, state text, subject_type text,
  subject_id uuid, subject_preview jsonb, created_at timestamptz, edited_at timestamptz,
  mine boolean, unavailable text, comment_count integer, reaction_counts jsonb, my_reaction text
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
  return query
  select g.post_id, g.author_actor_id, a.kind, a.name, a.avatar_media_id, a.hidden, g.text,
    g.photo_media_ids, g.link_url, g.group_id, g.content_language, g.state, g.subject_type,
    g.subject_id, g.subject_preview, g.created_at, g.edited_at, g.mine, g.unavailable,
    n.comment_count, n.reaction_counts, n.my_reaction
  from content.get_post(auth.uid(), get_post.post) g
  left join lateral content.author_card(g.author_actor_id, auth.uid()) a
    on g.post_id is not null
  left join lateral content.post_counts(auth.uid(), g.post_id) n on g.post_id is not null;
end
$$;

drop function api.list_comments(uuid, timestamptz, uuid, integer);
create function api.list_comments(
  post uuid, cursor_at timestamptz default null, cursor_id uuid default null,
  page_size integer default 30
)
returns table (
  comment_id uuid, author_actor_id uuid, author_kind text, author_name text,
  author_avatar_media_id uuid, author_hidden boolean, text text, state text,
  created_at timestamptz, mine boolean, reaction_counts jsonb, my_reaction text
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
  return query
  select c.comment_id, c.author_actor_id, a.kind, a.name, a.avatar_media_id, a.hidden, c.text,
    c.state, c.created_at, c.mine, c.reaction_counts, c.my_reaction
  from content.list_comments(
    auth.uid(), list_comments.post, list_comments.cursor_at, list_comments.cursor_id,
    list_comments.page_size) with ordinality c
  left join lateral content.author_card(c.author_actor_id, auth.uid()) a on true
  order by c.ordinality;
end
$$;

revoke execute on function
  api.get_post(uuid), api.list_comments(uuid, timestamptz, uuid, integer)
from public, anon, authenticated;
grant execute on function
  api.get_post(uuid), api.list_comments(uuid, timestamptz, uuid, integer)
to authenticated, service_role;

-- Timelines: author_hidden beside the author's card, from content.author_card,
-- so a hidden profile reads as on the post screen. Recreated from 0028; only
-- the author columns change.

drop function api.get_timeline(text, uuid, text);
drop function feed.get_timeline(uuid, text, uuid, text);

-- A page of a timeline as the caller sees it. `id` is the group or actor for
-- those kinds and null otherwise; `cursor` is null for the first page. JIT
-- off: a page runs many small queries, where compiling costs more than it saves.
create function feed.get_timeline(account uuid, kind text, id uuid, cursor text)
returns table (
  post_id uuid, author_actor_id uuid, author_kind text, author_name text,
  author_avatar_media_id uuid, author_hidden boolean, text text, photo_media_ids uuid[],
  link_url text, group_id uuid, content_language text, state text, subject_type text,
  subject_id uuid, subject_preview jsonb,
  created_at timestamptz, edited_at timestamptz, mine boolean, comment_count integer,
  reaction_counts jsonb, my_reaction text, next_cursor text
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
    ) or graph.blocked_between(actors.actor_of(get_timeline.account), get_timeline.id) then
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
    case when more and u.ord = page_size then feed.encode_cursor(p.created_at, p.post_id) end
  from unnest(ids) with ordinality u (post_id, ord)
  join content.posts_visible p on p.post_id = u.post_id
  join content.posts r on r.post_id = p.post_id
  cross join lateral content.author_card(p.author_actor_id, get_timeline.account) a
  left join lateral content.post_counts(get_timeline.account, p.post_id) n on true
  order by u.ord;
end
$$;

revoke execute on function feed.get_timeline(uuid, text, uuid, text)
from public, anon, authenticated;
grant execute on function feed.get_timeline(uuid, text, uuid, text) to service_role;

create function api.get_timeline(kind text, id uuid default null, cursor text default null)
returns table (
  post_id uuid, author_actor_id uuid, author_kind text, author_name text,
  author_avatar_media_id uuid, author_hidden boolean, text text, photo_media_ids uuid[],
  link_url text, group_id uuid, content_language text, state text, subject_type text,
  subject_id uuid, subject_preview jsonb,
  created_at timestamptz, edited_at timestamptz, mine boolean, comment_count integer,
  reaction_counts jsonb, my_reaction text, next_cursor text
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
  return query select * from feed.get_timeline(
    auth.uid(), get_timeline.kind, get_timeline.id, get_timeline.cursor);
end
$$;

revoke execute on function api.get_timeline(text, uuid, text) from public, anon, authenticated;
grant execute on function api.get_timeline(text, uuid, text) to authenticated, service_role;

-- Same columns as before; hidden profiles only for the account behind them
-- (its own member actor, or a page it has a role on).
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
    not moderation.is_hidden('profile', a.actor_id)
    or ((select auth.uid()) is not null and a.account_id = (select auth.uid()))
    or ((select auth.uid()) is not null
        and a.actor_id in (select r.page_actor_id from actors.page_roles r
                           where r.account_id = (select auth.uid())))
  );

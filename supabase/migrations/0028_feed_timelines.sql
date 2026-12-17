-- 0028 feed timelines (K50): everyone, following, group and actor, computed
-- at read time from content.posts_visible (spec 4.11). No timeline tables (D3).
--
-- Rules, as decided here:
-- * Everyone is public content only: published posts with no group or in a
--   public group (groups.is_public). A private group's posts never show there,
--   even to its members, and neither do held posts, even to their author.
-- * The source cap: Everyone shows at most `feed.source_daily_cap` news
--   articles per page per UTC calendar day, the earliest ones of that day, so
--   a later post never pushes out one already shown. A news article is a
--   subject post of type 'article' (only content.publish_subject_post writes
--   subject posts, and only as a page). A page's events and resources are not
--   capped. Until the sources module binds pages to sources, every page's
--   articles count; it may then narrow the cap to pages bound to a source.
--   An article that is hidden or deleted no longer counts. The page's own
--   timeline, Following and groups are not capped. A cap of 0 or less is none.
-- * Following: posts by actors I follow, posts in groups I joined, and my own
--   posts (so a member sees what they just wrote, held ones included). Up to
--   30 followees and groups are each read through posts_author or posts_group;
--   past that one walk of posts_published tests the id arrays first.
-- * Group: only when the caller may view the group. Actor: the actor's posts
--   the caller may see, held ones included for their author, as posts_visible
--   says; kv:not_found when either has blocked the other. A muted actor's
--   page reads as empty.
-- * An item's author name and picture are null when a moderator hid the
--   author's profile; the post itself follows visible_to.
-- * A page holds 20 items, newest first. When another page follows, the last
--   item carries next_cursor, an opaque base64url text of its (created_at,
--   post_id); every other next_cursor is null. Passing it gives the next page;
--   keyset order means no item repeats when new posts arrive in between.
--
-- The per-kind queries are functions only get_timeline and the server may
-- run; members reach them only through api.get_timeline (security definer).
-- supabase/tests/065 checks what a page reads at volume.

create schema if not exists feed;
revoke all on schema feed from public, anon, authenticated;
grant usage on schema feed to service_role;

alter default privileges in schema feed revoke execute on functions from public;
alter default privileges in schema feed revoke execute on functions from anon, authenticated;

-- Placeholder until Logan sets the launch value (decision K51).
insert into kernel.config (key, value) values ('feed.source_daily_cap', '3')
on conflict (key) do nothing;

-- Everyone and Following walk published posts newest first; group and actor
-- timelines use posts_group and posts_author (0019). posts_public (0019) is no
-- longer used by any query; a later cleanup may drop it.
create index posts_published on content.posts (created_at desc, post_id desc)
  where state = 'published';

-- Predicates from lower modules ------------------------------------------------------

-- An active public group: its posts are public content. `cost 10` (a key
-- lookup): Following tests it before the costlier visible_to.
create function groups.is_public("group" uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
cost 10
as $$
  select exists (
    select from groups.groups g
    where g.group_id = is_public."group" and g.state = 'active' and g.visibility = 'public')
$$;

-- The actors the account's member actor follows. Answers only for the caller
-- or the server, like groups.member_group_ids.
create function graph.followee_ids(account uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select f.followee_actor_id
  from graph.follows f
  where (auth.uid() is null or auth.uid() = followee_ids.account)
    and f.follower_actor_id = actors.actor_of(followee_ids.account)
$$;

revoke execute on function groups.is_public(uuid), graph.followee_ids(uuid)
from public, anon, authenticated;
grant execute on function groups.is_public(uuid), graph.followee_ids(uuid) to service_role;

-- Cursor ------------------------------------------------------------------------------

-- Immutable: the format has no locale-dependent field and the time is in UTC.
create function feed.encode_cursor(at timestamptz, id uuid)
returns text
language sql
immutable
set search_path = ''
as $$
  select translate(
    encode(convert_to(
      to_char(encode_cursor.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
        || '/' || encode_cursor.id, 'UTF8'), 'base64'),
    E'+/=\n', '-_')
$$;

-- The (created_at, post_id) a cursor stands for; kv:invalid when it is not one.
create function feed.decode_cursor(cursor text, out at timestamptz, out id uuid)
language plpgsql
stable
set search_path = ''
as $$
declare
  b64 text;
  parts text[];
begin
  if decode_cursor.cursor !~ '^[A-Za-z0-9_-]{1,120}$' then
    raise exception 'kv:invalid';
  end if;
  b64 := translate(decode_cursor.cursor, '-_', '+/');
  b64 := b64 || repeat('=', (4 - length(b64) % 4) % 4);
  parts := regexp_match(convert_from(decode(b64, 'base64'), 'UTF8'),
    '^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6})/'
    '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
  if parts is null then
    raise exception 'kv:invalid';
  end if;
  at := parts[1]::timestamp at time zone 'UTC';
  id := parts[2]::uuid;
exception
  when raise_exception then
    raise;
  when others then
    raise exception 'kv:invalid';
end
$$;

-- Timelines: post ids and times, before (before_at, before_id) --------------------------

create function feed.everyone(before_at timestamptz, before_id uuid, n integer, cap integer)
returns table (post_id uuid, created_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select p.post_id, p.created_at
  from content.posts_visible p
  where p.state = 'published'
    and (p.created_at, p.post_id) < (everyone.before_at, everyone.before_id)
    and (p.group_id is null or groups.is_public(p.group_id))
    -- The source cap (0: none): fewer than `cap` earlier articles by this page that UTC day.
    and (everyone.cap = 0
         or p.subject_type is distinct from 'article'
         or (select count(*) from (
               select from content.posts_visible q
               where q.author_actor_id = p.author_actor_id
                 and q.subject_type = 'article' and q.state = 'published'
                 and q.created_at >= date_trunc('day', p.created_at, 'UTC')
                 and (q.created_at, q.post_id) < (p.created_at, p.post_id)
               limit everyone.cap) earlier) < everyone.cap)
  order by p.created_at desc, p.post_id desc
  limit everyone.n
$$;

-- Posts by `followees`, in `joined` groups, or by `me` (held ones included).
-- Up to 30 sources, each is read in index order (newest n, with ties) so
-- visible_to runs only on rows a page needs; a bitmap scan's sort would run it
-- on all of them. The count tests are one-time filters: one branch reads.
create function feed.following(
  followees uuid[], joined uuid[], me uuid, before_at timestamptz, before_id uuid, n integer
)
returns table (post_id uuid, created_at timestamptz)
language sql
stable
set search_path = ''
set enable_bitmapscan = off
as $$
  select t.post_id, t.created_at
  from (
    (select p.post_id, p.created_at
     from content.posts_visible p
     where cardinality(following.followees) + cardinality(following.joined) > 30
       and p.state = 'published'
       and (p.author_actor_id = any(following.followees) or p.group_id = any(following.joined))
       and (p.created_at, p.post_id) < (following.before_at, following.before_id)
     order by p.created_at desc, p.post_id desc
     limit following.n)
    union
    -- Skip followees hidden from me or inactive; joined groups have their own read.
    select s.post_id, s.created_at
    from unnest(following.followees) f (actor)
    cross join lateral (
      select p.post_id, p.created_at
      from content.posts_visible p
      where p.author_actor_id = f.actor and p.state = 'published'
        and (p.group_id is null or groups.is_public(p.group_id))
        and (p.created_at, p.post_id) < (following.before_at, following.before_id)
      order by p.created_at desc
      fetch first (following.n) rows with ties) s
    where cardinality(following.followees) + cardinality(following.joined) <= 30
      and exists (select from actors.actors a where a.actor_id = f.actor and a.status = 'active')
      and not coalesce(graph.hidden_between(following.me, f.actor), true)
    union
    select s.post_id, s.created_at
    from unnest(following.joined) g (grp)
    cross join lateral (
      select p.post_id, p.created_at
      from content.posts_visible p
      where p.group_id = g.grp and p.state = 'published'
        and (p.created_at, p.post_id) < (following.before_at, following.before_id)
      order by p.created_at desc
      fetch first (following.n) rows with ties) s
    where cardinality(following.followees) + cardinality(following.joined) <= 30
    union
    (select p.post_id, p.created_at
     from content.posts_visible p
     where p.author_actor_id = following.me
       and (p.created_at, p.post_id) < (following.before_at, following.before_id)
     order by p.created_at desc, p.post_id desc
     limit following.n)
  ) t
  order by t.created_at desc, t.post_id desc
  limit following.n
$$;

create function feed.group_posts("group" uuid, before_at timestamptz, before_id uuid, n integer)
returns table (post_id uuid, created_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select p.post_id, p.created_at
  from content.posts_visible p
  where p.group_id = group_posts."group"
    and (p.created_at, p.post_id) < (group_posts.before_at, group_posts.before_id)
  order by p.created_at desc, p.post_id desc
  limit group_posts.n
$$;

create function feed.actor_posts(actor uuid, before_at timestamptz, before_id uuid, n integer)
returns table (post_id uuid, created_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select p.post_id, p.created_at
  from content.posts_visible p
  where p.author_actor_id = actor_posts.actor
    and (p.created_at, p.post_id) < (actor_posts.before_at, actor_posts.before_id)
  order by p.created_at desc, p.post_id desc
  limit actor_posts.n
$$;

-- A page of a timeline as the caller sees it. `id` is the group or actor for
-- those kinds and null otherwise; `cursor` is null for the first page. JIT
-- off: a page runs many small queries, where compiling costs more than it saves.
create function feed.get_timeline(account uuid, kind text, id uuid, cursor text)
returns table (
  post_id uuid, author_actor_id uuid, author_kind text, author_name text,
  author_avatar_media_id uuid, text text, photo_media_ids uuid[], link_url text, group_id uuid,
  content_language text, state text, subject_type text, subject_id uuid, subject_preview jsonb,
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
  select p.post_id, p.author_actor_id, a.kind,
    case when not h.hidden then coalesce(m.display_name, pg.name) end,
    case when not h.hidden then m.avatar_media_id end,
    p.text, p.photo_media_ids, p.link_url, p.group_id, p.content_language,
    p.state, p.subject_type, p.subject_id, p.subject_preview, p.created_at, p.edited_at,
    r.account_id is not distinct from get_timeline.account, n.comment_count,
    n.reaction_counts, n.my_reaction,
    case when more and u.ord = page_size then feed.encode_cursor(p.created_at, p.post_id) end
  from unnest(ids) with ordinality u (post_id, ord)
  join content.posts_visible p on p.post_id = u.post_id
  join content.posts r on r.post_id = p.post_id
  join actors.actors a on a.actor_id = p.author_actor_id
  cross join lateral (select moderation.is_hidden('profile', a.actor_id) as hidden) h
  left join actors.member_profiles m on m.actor_id = a.actor_id
  left join actors.pages pg on pg.actor_id = a.actor_id
  left join lateral content.post_counts(get_timeline.account, p.post_id) n on true
  order by u.ord;
end
$$;

revoke execute on all functions in schema feed from public, anon, authenticated;
grant execute on all functions in schema feed to service_role;

-- api ---------------------------------------------------------------------------------

create function api.get_timeline(kind text, id uuid default null, cursor text default null)
returns table (
  post_id uuid, author_actor_id uuid, author_kind text, author_name text,
  author_avatar_media_id uuid, text text, photo_media_ids uuid[], link_url text, group_id uuid,
  content_language text, state text, subject_type text, subject_id uuid, subject_preview jsonb,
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

-- 0095 a post with a link carries the linked page's title.
--
-- 0022 fetches a link's title for the composer and keeps it by the link's hash, but no
-- read of a post gave it, so a posted link showed only its site's address. api.get_post
-- and api.get_timeline gain `link_title`: the stored title, or null when the link was
-- never fetched or its page has none. It is not fetched again when it gets old: an old
-- title still says what the link is, and the next member to post the link renews it.
--
-- The title is the page's own words, which nobody here wrote and no filter has read, so
-- one with a term on the word filter (either list) is left out and the address shows
-- alone. Both functions are otherwise as in 0030 and 0035.

create function content.link_title(url text)
returns text
language sql
stable
set search_path = ''
as $$
  select p.title
  from content.link_previews p
  where p.url_hash = content.url_hash(link_title.url)
    and p.title is not null
    and not exists (select from moderation.filter_match(p.title) f where f.list is not null)
$$;

revoke execute on function content.link_title(text) from public, anon, authenticated;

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
  reaction_counts jsonb, my_reaction text, next_cursor text, link_title text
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

drop function api.get_post(uuid);
create function api.get_post(post uuid)
returns table (
  post_id uuid, author_actor_id uuid, author_kind text, author_name text,
  author_avatar_media_id uuid, author_hidden boolean, text text, photo_media_ids uuid[],
  link_url text, group_id uuid, content_language text, state text, subject_type text,
  subject_id uuid, subject_preview jsonb, created_at timestamptz, edited_at timestamptz,
  mine boolean, unavailable text, comment_count integer, reaction_counts jsonb, my_reaction text,
  shareable boolean, link_title text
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
    n.comment_count, n.reaction_counts, n.my_reaction,
    case when g.post_id is not null
      then g.state = 'published' and content.shareable(g.group_id) end,
    content.link_title(g.link_url)
  from content.get_post(auth.uid(), get_post.post) g
  left join lateral content.author_card(g.author_actor_id, auth.uid()) a
    on g.post_id is not null
  left join lateral content.post_counts(auth.uid(), g.post_id) n on g.post_id is not null;
end
$$;

revoke execute on function api.get_post(uuid) from public, anon, authenticated;
grant execute on function api.get_post(uuid) to authenticated, service_role;

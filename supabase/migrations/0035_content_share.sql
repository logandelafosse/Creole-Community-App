-- 0035 sharing a post outside the app (K61, US-21).
--
-- get_post gains `shareable`: whether the caller may share the post's link.
-- A post in a private group never may, even for a member who reads it (tech
-- spec 3.8), and neither may a post that is not published (a held post its
-- author still sees): content.shareOut and the post screen's Share button go
-- by it, so the rule stays on the server. Null when no post row comes back
-- (gone, or a private group the caller isn't in). Only api.get_post is recreated, from
-- 0030, with the one new column; it is not a write RPC.

-- A post in this group (null: none) may be shared outside the app.
create function content.shareable("group" uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select shareable."group" is null
    or exists (
      select from groups.groups g
      where g.group_id = shareable."group" and g.visibility = 'public'
    )
$$;

revoke execute on function content.shareable(uuid) from public, anon, authenticated;
grant execute on function content.shareable(uuid) to service_role;

drop function api.get_post(uuid);
create function api.get_post(post uuid)
returns table (
  post_id uuid, author_actor_id uuid, author_kind text, author_name text,
  author_avatar_media_id uuid, author_hidden boolean, text text, photo_media_ids uuid[],
  link_url text, group_id uuid, content_language text, state text, subject_type text,
  subject_id uuid, subject_preview jsonb, created_at timestamptz, edited_at timestamptz,
  mine boolean, unavailable text, comment_count integer, reaction_counts jsonb, my_reaction text,
  shareable boolean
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
      then g.state = 'published' and content.shareable(g.group_id) end
  from content.get_post(auth.uid(), get_post.post) g
  left join lateral content.author_card(g.author_actor_id, auth.uid()) a
    on g.post_id is not null
  left join lateral content.post_counts(auth.uid(), g.post_id) n on g.post_id is not null;
end
$$;

revoke execute on function api.get_post(uuid) from public, anon, authenticated;
grant execute on function api.get_post(uuid) to authenticated, service_role;

-- 0066 Hidden profiles stay out of follower and following lists.
--
-- api.followers and api.following gave a hidden profile's name and picture to
-- every member (found by supabase/tests/105_hidden_profiles.test.sql). graph
-- can't ask moderation (same layer), so the api wrappers blank the name and
-- picture, as get_post and get_timeline do; the row stays so pages keep their
-- size and the cursor keeps working. The account behind the profile, and a
-- manager of a hidden page, still see it.

create function moderation.profile_hidden_from(account uuid, actor uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select moderation.is_hidden('profile', profile_hidden_from.actor)
    and not exists (
      select from actors.actors a
      where a.actor_id = profile_hidden_from.actor
        and a.account_id = profile_hidden_from.account)
    and not exists (
      select from actors.page_roles r
      where r.page_actor_id = profile_hidden_from.actor
        and r.account_id = profile_hidden_from.account)
$$;

revoke execute on function moderation.profile_hidden_from(uuid, uuid)
  from public, anon, authenticated;
grant execute on function moderation.profile_hidden_from(uuid, uuid) to service_role;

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
  return query
  select l.actor_id, l.kind,
    case when h.hidden then null else l.name end,
    case when h.hidden then null else l.avatar_media_id end,
    l.followed_at
  from graph.list_follows(
    auth.uid(), followers.actor, 'followers', followers.cursor_at, followers.cursor_id,
    followers.page_size) l
  cross join lateral (
    select moderation.profile_hidden_from(auth.uid(), l.actor_id) as hidden) h;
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
  return query
  select l.actor_id, l.kind,
    case when h.hidden then null else l.name end,
    case when h.hidden then null else l.avatar_media_id end,
    l.followed_at
  from graph.list_follows(
    auth.uid(), following.actor, 'following', following.cursor_at, following.cursor_id,
    following.page_size) l
  cross join lateral (
    select moderation.profile_hidden_from(auth.uid(), l.actor_id) as hidden) h;
end
$$;

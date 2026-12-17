-- 0019 content posts (K45): posts, the visibility predicate, and creating,
-- deleting and reading one post.
--
-- content.visible_to(viewer, post) is the one rule for who sees a post (spec
-- 3.4). content.posts_visible applies it, and every read of posts goes
-- through that view (invariant 2). The table's RLS policy applies the same
-- predicate, so a direct read can't see more.
--
-- A post is written by an actor (the member, or a page they manage) and
-- records the account behind it. Sources and events publish subject posts as
-- a page with content.publish_subject_post (server only), which have no
-- account behind them.

create schema if not exists content;
revoke all on schema content from public, anon;
grant usage on schema content to authenticated, service_role;

alter default privileges in schema content revoke execute on functions from public;
alter default privileges in schema content revoke execute on functions from anon, authenticated;

-- Placeholder until Logan decides photos per post (K40).
insert into kernel.config (key, value) values ('content.max_photos', '4')
on conflict (key) do nothing;

create table content.posts (
  post_id uuid primary key default gen_random_uuid(),
  author_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  -- The account behind the post; null only for a subject post from a source.
  account_id uuid references identity.accounts (account_id) on delete cascade,
  text text check (length(text) <= 5000),
  -- Media of purpose 'post'; registered in media.referrers below.
  photo_media_ids uuid[] not null default '{}',
  link_url text check (link_url ~ '^https?://\S+$' and length(link_url) <= 2048),
  group_id uuid references groups.groups (group_id) on delete cascade,
  content_language text not null check (content_language in ('en', 'fr', 'lou')),
  state text not null default 'published' check (state in ('published', 'held', 'deleted')),
  screening_state text not null default 'pending'
    check (screening_state in ('pending', 'passed', 'flagged', 'skipped')),
  subject_type text check (subject_type in ('article', 'event', 'resource')),
  subject_id uuid,
  subject_preview jsonb,
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  check ((subject_type is null) = (subject_id is null)),
  check (account_id is not null or subject_type is not null),
  check ((state = 'deleted') = (deleted_at is not null)),
  check (text is not null or cardinality(photo_media_ids) > 0 or link_url is not null
         or subject_type is not null)
);
create index posts_group on content.posts (group_id, created_at desc);
create index posts_author on content.posts (author_actor_id, created_at desc);
create index posts_public on content.posts (created_at desc)
  where group_id is null and state = 'published';
-- A source publishes each subject once per page.
create unique index posts_one_subject
  on content.posts (author_actor_id, subject_type, subject_id) where subject_id is not null;

alter table content.posts enable row level security;

insert into media.referrers values ('content', 'posts', 'photo_media_ids');

-- Visibility -----------------------------------------------------------------------

-- Spec 3.4. Runs as the caller; each predicate it asks answers only for the
-- caller (or the server), so it can't be used to look through someone else's eyes.
create function content.visible_to(viewer uuid, post content.posts)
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
    and not coalesce(
      graph.hidden_between(actors.actor_of(visible_to.viewer), (post).author_actor_id), true)
    and not moderation.is_hidden('post', (post).post_id)
    and ((post).group_id is null or groups.can_view(visible_to.viewer, (post).group_id))
$$;

create policy posts_visible on content.posts
  for select to authenticated
  using (content.visible_to((select auth.uid()), posts));

-- Leaves out account_id: who is behind a page's post is not for readers.
create view content.posts_visible with (security_invoker = true) as
select p.post_id, p.author_actor_id, p.text, p.photo_media_ids, p.link_url, p.group_id,
  p.content_language, p.state, p.screening_state, p.subject_type, p.subject_id,
  p.subject_preview, p.created_at, p.edited_at, p.deleted_at
from content.posts p
where content.visible_to((select auth.uid()), p);

revoke all on all tables in schema content from public, anon, authenticated;
grant select on content.posts, content.posts_visible to authenticated;
grant select, insert, update, delete on all tables in schema content to service_role;

-- The post subject type ------------------------------------------------------------

-- Null when the post is gone, or when a member asks about one they can't see.
create function content.post_snapshot(subject_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'post_id', p.post_id, 'author_actor_id', p.author_actor_id, 'text', p.text,
    'photo_media_ids', to_jsonb(p.photo_media_ids), 'link_url', p.link_url,
    'group_id', p.group_id, 'content_language', p.content_language, 'state', p.state,
    'subject_type', p.subject_type, 'subject_id', p.subject_id)
  from content.posts p
  where p.post_id = post_snapshot.subject_id and p.state <> 'deleted'
    and (auth.uid() is null or content.visible_to(auth.uid(), p))
$$;

-- moderation.hidden_subjects is what visible_to reads; nothing to copy here.
create function content.post_set_hidden(subject_id uuid, hidden boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  select null::void
$$;

create function content.post_scope(subject_id uuid)
returns table (scope_kind text, scope_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select case when p.group_id is null then 'global' else 'group' end, p.group_id
  from content.posts p
  where p.post_id = post_scope.subject_id
$$;

create function content.post_owner(subject_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.account_id from content.posts p where p.post_id = post_owner.subject_id
$$;

insert into moderation.subject_types (type, snapshot_fn, set_hidden_fn, scope_fn, owner_fn)
values ('post',
        'content.post_snapshot(uuid)',
        'content.post_set_hidden(uuid,boolean)',
        'content.post_scope(uuid)',
        'content.post_owner(uuid)');

-- Writes ----------------------------------------------------------------------------

-- Post as `acting_as` (the caller or a page they manage), optionally in a
-- group they belong to. A held term or a low trust tier holds the post for
-- review; `reason` then says why.
create function content.create_post(
  account uuid, acting_as uuid, content_language text, body text, photo_ids uuid[],
  link text, "group" uuid
)
returns table (post_id uuid, state text, reason text)
language plpgsql
set search_path = ''
as $$
declare
  clean text := nullif(btrim(create_post.body), '');
  photos uuid[] := coalesce(create_post.photo_ids, '{}');
  gate moderation.admission;
  new_id uuid;
  new_state text;
begin
  gate := moderation.admit('post', clean);
  new_state := case when moderation.require(gate) = 'hold' then 'held' else 'published' end;

  if not coalesce(actors.can_act_as(create_post.account, create_post.acting_as), false)
     or (create_post."group" is not null
         and not groups.can_post(create_post.account, create_post."group")) then
    raise exception 'kv:forbidden';
  end if;
  if cardinality(photos) > kernel.config_int('content.max_photos', 4) then
    raise exception 'kv:too_many_photos';
  end if;
  if (clean is null and cardinality(photos) = 0 and nullif(btrim(create_post.link), '') is null)
     or cardinality(photos) <> (select count(distinct x) from unnest(photos) x)
     or exists (
       select from unnest(photos) x
       where not exists (
         select from media.media m
         where m.media_id = x and m.owner_account_id = create_post.account
           and m.purpose = 'post')) then
    raise exception 'kv:invalid';
  end if;

  insert into content.posts as p
    (author_actor_id, account_id, text, photo_media_ids, link_url, group_id,
     content_language, state)
  values (create_post.acting_as, create_post.account, clean, photos,
          nullif(btrim(create_post.link), ''), create_post."group",
          create_post.content_language, new_state)
  returning p.post_id into new_id;

  perform kernel.emit('post.published', jsonb_build_object(
    'post_id', new_id, 'author_actor_id', create_post.acting_as,
    'group_id', create_post."group", 'state', new_state));

  return query select new_id, new_state,
    case when new_state = 'held' then gate.reason_code end;
exception
  when check_violation or not_null_violation then
    raise exception 'kv:invalid';
end
$$;

-- Soft delete by the account behind the post. Like unfollow and leave it only
-- takes something back, so it skips admit: a member under a moderation
-- suspension can still remove their own post. require_participant still
-- refuses an account whose access is suspended. Deleting twice is a no-op.
create function content.delete_post(account uuid, post uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  gone content.posts;
begin
  perform identity.require_participant(delete_post.account);
  update content.posts p set state = 'deleted', deleted_at = now()
  where p.post_id = delete_post.post and p.account_id = delete_post.account
    and p.state <> 'deleted'
  returning p.* into gone;

  if gone.post_id is not null then
    perform kernel.emit('post.deleted', jsonb_build_object(
      'post_id', gone.post_id, 'author_actor_id', gone.author_actor_id,
      'group_id', gone.group_id));
  elsif not exists (
    select from content.posts p
    where p.post_id = delete_post.post and p.account_id = delete_post.account
  ) then
    raise exception 'kv:not_found';
  end if;
end
$$;

-- A page's post featuring an article, event or resource. Server only.
create function content.publish_subject_post(
  page_actor uuid, subject_type text, subject_id uuid, preview jsonb, lang text
)
returns uuid
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  new_id uuid;
begin
  if not exists (
    select from actors.actors a
    where a.actor_id = publish_subject_post.page_actor and a.kind = 'page' and a.status = 'active'
  ) then
    raise exception 'kv:invalid';
  end if;

  insert into content.posts as p
    (author_actor_id, content_language, subject_type, subject_id, subject_preview,
     screening_state)
  values (publish_subject_post.page_actor, publish_subject_post.lang,
          publish_subject_post.subject_type, publish_subject_post.subject_id,
          publish_subject_post.preview, 'skipped')
  on conflict (author_actor_id, subject_type, subject_id) where subject_id is not null
  do nothing
  returning p.post_id into new_id;

  if new_id is null then
    select p.post_id into new_id
    from content.posts p
    where p.author_actor_id = publish_subject_post.page_actor
      and p.subject_type = publish_subject_post.subject_type
      and p.subject_id = publish_subject_post.subject_id;
  else
    perform kernel.emit('post.published', jsonb_build_object(
      'post_id', new_id, 'author_actor_id', publish_subject_post.page_actor,
      'group_id', null, 'state', 'published'));
  end if;
  return new_id;
exception
  when check_violation or not_null_violation then
    raise exception 'kv:invalid';
end
$$;

-- Reads -----------------------------------------------------------------------------

-- The post as the caller sees it, or one row saying why not: 'private_group'
-- (with the group id) when only membership of an active group stands in the
-- way, else 'gone' with no ids. posts_visible answers for auth.uid(), so
-- `account` must be the caller.
create function content.get_post(account uuid, post uuid)
returns table (
  post_id uuid, author_actor_id uuid, text text, photo_media_ids uuid[], link_url text,
  group_id uuid, content_language text, state text, subject_type text, subject_id uuid,
  subject_preview jsonb, created_at timestamptz, edited_at timestamptz, mine boolean,
  unavailable text
)
language plpgsql
stable
set search_path = ''
as $$
declare
  p content.posts;
  seen record;
  grp uuid;
begin
  perform identity.require_participant(get_post.account);
  if get_post.account is distinct from auth.uid() then
    raise exception 'kv:forbidden';
  end if;

  select r.* into p from content.posts r where r.post_id = get_post.post;
  select s.* into seen from content.posts_visible s where s.post_id = get_post.post;
  if found then
    return query select seen.post_id, seen.author_actor_id, seen.text, seen.photo_media_ids,
      seen.link_url, seen.group_id, seen.content_language, seen.state, seen.subject_type,
      seen.subject_id, seen.subject_preview, seen.created_at, seen.edited_at,
      p.account_id = get_post.account, null;
    return;
  end if;

  grp := p.group_id;
  p.group_id := null;
  if grp is null or not content.visible_to(get_post.account, p)
     or not exists (select from groups.groups g where g.group_id = grp and g.state = 'active') then
    grp := null;
  end if;
  return query select null::uuid, null::uuid, null, null::uuid[], null, grp, null, null,
    null, null::uuid, null::jsonb, null::timestamptz, null::timestamptz, null::boolean,
    case when grp is null then 'gone' else 'private_group' end;
end
$$;

revoke execute on all functions in schema content from public, anon, authenticated;
grant execute on all functions in schema content to service_role;
grant execute on function content.visible_to(uuid, content.posts) to authenticated;

-- api ---------------------------------------------------------------------------------

create function api.create_post(
  acting_as uuid, content_language text, text text default null, photo_ids uuid[] default null,
  link text default null, "group" uuid default null
)
returns table (post_id uuid, state text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from content.create_post(
    auth.uid(), create_post.acting_as, create_post.content_language, create_post.text,
    create_post.photo_ids, create_post.link, create_post."group");
end
$$;

create function api.delete_post(post uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform content.delete_post(auth.uid(), delete_post.post);
end
$$;

create function api.get_post(post uuid)
returns table (
  post_id uuid, author_actor_id uuid, text text, photo_media_ids uuid[], link_url text,
  group_id uuid, content_language text, state text, subject_type text, subject_id uuid,
  subject_preview jsonb, created_at timestamptz, edited_at timestamptz, mine boolean,
  unavailable text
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
  return query select * from content.get_post(auth.uid(), get_post.post);
end
$$;

revoke execute on function
  api.create_post(uuid, text, text, uuid[], text, uuid), api.delete_post(uuid), api.get_post(uuid)
from public, anon, authenticated;
grant execute on function
  api.create_post(uuid, text, text, uuid[], text, uuid), api.delete_post(uuid), api.get_post(uuid)
to authenticated, service_role;

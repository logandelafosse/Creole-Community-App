-- 0020 comments and reactions (K46).
--
-- A comment answers a post: flat, not editable, deleted only by the account
-- behind it. A reaction is one tap on a post or a comment, one per member per
-- target; reacting again changes it, a null kind clears it.
--
-- Commenting and reacting need the target to be published and visible to the
-- caller. content.comment_visible_to adds the comment's own checks (state,
-- active author, hidden_between, hidden comment or author) to content.visible_to
-- for its post, and every read of comments goes through it. Counts are
-- computed from the same predicates, so they match the rows a member sees.

-- Placeholders until Logan sets them (K40), like the limits in 0015.
insert into kernel.config (key, value) values
  ('moderation.limit_reaction_new', '{"count": 200, "period_seconds": 86400}'),
  ('moderation.limit_reaction_standard', '{"count": 1000, "period_seconds": 86400}'),
  ('moderation.limit_reaction_low', '{"count": 100, "period_seconds": 86400}')
on conflict (key) do nothing;

-- Tables ----------------------------------------------------------------------------

-- A small fixed set; placeholders until Logan decides the kinds. The client
-- shows each through a catalog key, never this text.
create table content.reaction_kinds (
  kind text primary key check (kind ~ '^[a-z_]+$'),
  sort smallint not null unique
);
insert into content.reaction_kinds (kind, sort) values
  ('like', 1), ('love', 2), ('laugh', 3), ('wow', 4), ('sad', 5);

create table content.comments (
  comment_id uuid primary key default gen_random_uuid(),
  post_id uuid not null references content.posts (post_id) on delete cascade,
  author_actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  account_id uuid not null references identity.accounts (account_id) on delete cascade,
  text text not null check (length(text) between 1 and 2000),
  state text not null default 'published' check (state in ('published', 'held', 'deleted')),
  -- clock_timestamp keeps comments in the order they were written.
  created_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz,
  check ((state = 'deleted') = (deleted_at is not null))
);
create index comments_post on content.comments (post_id, created_at, comment_id);
create index comments_account on content.comments (account_id);

create table content.reactions (
  target_type text not null check (target_type in ('post', 'comment')),
  target_id uuid not null,
  actor_id uuid not null references actors.actors (actor_id) on delete cascade,
  kind text not null references content.reaction_kinds (kind),
  created_at timestamptz not null default now(),
  primary key (target_type, target_id, actor_id)
);
create index reactions_actor on content.reactions (actor_id);

alter table content.reaction_kinds enable row level security;
alter table content.comments enable row level security;
alter table content.reactions enable row level security;

-- Let admit count reactions under their own limits.
create or replace function moderation.admit(action_kind text, body text default null)
returns moderation.admission
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  account uuid := auth.uid();
  problem text;
  suspended_until timestamptz;
  tier text;
  lim record;
  win timestamptz;
  used integer;
  hit record;
  result moderation.admission := ('allow', null, null)::moderation.admission;
begin
  if action_kind not in (
    'post', 'comment', 'reaction', 'message', 'profile', 'page', 'group', 'event',
    'report', 'follow', 'join_group', 'claim', 'unfurl'
  ) then
    raise exception 'kv:invalid' using detail = 'unknown action kind ' || coalesce(action_kind, 'null');
  end if;

  if account is null then
    return ('reject', 'unauthenticated', null)::moderation.admission;
  end if;

  problem := identity.participation_problem(account);
  if problem is not null then
    return ('reject', problem, null)::moderation.admission;
  end if;

  select max(s.until) into suspended_until
  from moderation.sanctions s
  where s.account_id = account
    and s.kind = 'suspension'
    and s.starts_at <= now()
    and s.until > now();
  if suspended_until is not null then
    return ('reject', 'suspended', suspended_until)::moderation.admission;
  end if;

  tier := moderation.trust_tier(account);
  select * into lim from moderation.limit_for(action_kind, tier);
  if found then
    win := to_timestamp(
      floor(extract(epoch from now()) / lim.period_seconds) * lim.period_seconds);
    select c.count into used
    from moderation.rate_counters c
    where c.account_id = account and c.action_kind = admit.action_kind
      and c.window_start = win and c.period_seconds = lim.period_seconds;
    if coalesce(used, 0) >= lim.max_count then
      return ('reject', 'rate_limited', win + make_interval(secs => lim.period_seconds))
        ::moderation.admission;
    end if;
  end if;

  if body is not null then
    select * into hit from moderation.filter_match(body);
    if found and hit.list = 'block' then
      return ('reject', 'blocked_term', null)::moderation.admission;
    elsif found then
      result := ('hold', 'held_term', null)::moderation.admission;
    end if;
  end if;

  if result.decision = 'allow' and tier = 'low' and action_kind in ('post', 'comment') then
    result := ('hold', 'held_for_review', null)::moderation.admission;
  end if;

  -- Count the write. It rolls back with the write if the write fails.
  if lim.max_count is not null then
    insert into moderation.rate_counters as c
      (account_id, action_kind, window_start, period_seconds, count)
    values (account, admit.action_kind, win, lim.period_seconds, 1)
    on conflict on constraint rate_counters_pkey
    do update set count = c.count + 1;
  end if;

  return result;
end
$$;

-- Visibility -------------------------------------------------------------------------

-- Spec 3.4: a comment shows when its post does, it is published (or held and
-- the viewer's own), its author is active and not hidden from the viewer, and
-- neither it nor its author's profile is hidden.
create function content.comment_visible_to(viewer uuid, c content.comments)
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
    and not coalesce(
      graph.hidden_between(actors.actor_of(comment_visible_to.viewer), (c).author_actor_id), true)
    and not moderation.is_hidden('comment', (c).comment_id)
    and not moderation.is_hidden('profile', (c).author_actor_id)
    and exists (
      select from content.posts p
      where p.post_id = (c).post_id and content.visible_to(comment_visible_to.viewer, p))
$$;

create policy comments_visible on content.comments
  for select to authenticated
  using (content.comment_visible_to((select auth.uid()), comments));

-- Leaves out account_id, like posts_visible.
create view content.comments_visible with (security_invoker = true) as
select c.comment_id, c.post_id, c.author_actor_id, c.text, c.state, c.created_at
from content.comments c
where content.comment_visible_to((select auth.uid()), c);

-- A published post or comment the viewer can see: what may be answered or reacted to.
create function content.target_open_to(viewer uuid, target_type text, target_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select case target_open_to.target_type
    when 'post' then exists (
      select from content.posts p
      where p.post_id = target_open_to.target_id and p.state = 'published'
        and content.visible_to(target_open_to.viewer, p))
    when 'comment' then exists (
      select from content.comments c
      where c.comment_id = target_open_to.target_id and c.state = 'published'
        and content.comment_visible_to(target_open_to.viewer, c))
    else false
  end
$$;

-- Reactions on a target, by kind, from active actors not hidden from the
-- viewer and whose profile is not hidden, and the viewer's own. Callers check the target is visible first.
create function content.reaction_summary(viewer uuid, target_type text, target_id uuid)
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
      and not moderation.is_hidden('profile', r.actor_id)
    group by r.kind
  ) s
$$;

revoke all on content.reaction_kinds, content.comments, content.reactions, content.comments_visible
from public, anon, authenticated;
grant select on content.comments, content.comments_visible to authenticated;
grant select, insert, update, delete
  on content.reaction_kinds, content.comments, content.reactions to service_role;
grant select on content.comments_visible to service_role;

-- The comment subject type ---------------------------------------------------------

-- Null when the comment is gone, or when a member asks about one they can't see.
create function content.comment_snapshot(subject_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'comment_id', c.comment_id, 'post_id', c.post_id, 'author_actor_id', c.author_actor_id,
    'text', c.text, 'state', c.state)
  from content.comments c
  where c.comment_id = comment_snapshot.subject_id and c.state <> 'deleted'
    and (auth.uid() is null or content.comment_visible_to(auth.uid(), c))
$$;

-- moderation.hidden_subjects is what comment_visible_to reads; nothing to copy here.
create function content.comment_set_hidden(subject_id uuid, hidden boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  select null::void
$$;

create function content.comment_scope(subject_id uuid)
returns table (scope_kind text, scope_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select case when p.group_id is null then 'global' else 'group' end, p.group_id
  from content.comments c
  join content.posts p on p.post_id = c.post_id
  where c.comment_id = comment_scope.subject_id
$$;

create function content.comment_owner(subject_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.account_id from content.comments c where c.comment_id = comment_owner.subject_id
$$;

insert into moderation.subject_types (type, snapshot_fn, set_hidden_fn, scope_fn, owner_fn)
values ('comment',
        'content.comment_snapshot(uuid)',
        'content.comment_set_hidden(uuid,boolean)',
        'content.comment_scope(uuid)',
        'content.comment_owner(uuid)');

-- Writes ----------------------------------------------------------------------------

-- Comment as `acting_as` (the caller or a page they manage) on a published
-- post the caller can see and that is not hidden between `acting_as` and its
-- author. A held term or a low trust tier holds it.
create function content.add_comment(account uuid, acting_as uuid, post uuid, body text)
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
     or coalesce(graph.hidden_between(add_comment.acting_as, post_actor), false) then
    raise exception 'kv:not_found';
  end if;
  if clean is null then
    raise exception 'kv:invalid';
  end if;

  insert into content.comments as c (post_id, author_actor_id, account_id, text, state)
  values (add_comment.post, add_comment.acting_as, add_comment.account, clean, new_state)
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

-- Soft delete by the account behind the comment. Like delete_post it only
-- takes something back, so it skips admit. Deleting twice is a no-op.
create function content.delete_comment(account uuid, comment uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  gone content.comments;
begin
  perform identity.require_participant(delete_comment.account);
  update content.comments c set state = 'deleted', deleted_at = now()
  where c.comment_id = delete_comment.comment and c.account_id = delete_comment.account
    and c.state <> 'deleted'
  returning c.* into gone;

  if gone.comment_id is not null then
    perform kernel.emit('comment.deleted', jsonb_build_object(
      'comment_id', gone.comment_id, 'post_id', gone.post_id,
      'author_actor_id', gone.author_actor_id));
  elsif not exists (
    select from content.comments c
    where c.comment_id = delete_comment.comment and c.account_id = delete_comment.account
  ) then
    raise exception 'kv:not_found';
  end if;
end
$$;

-- Set the caller's own reaction on a post or comment they can see, or clear
-- it with a null kind: even on a target no longer visible, and without admit,
-- as it only takes something back. One per member per target. reaction.created
-- goes out only when one is newly set, not when its kind changes.
-- Additions to spec 4.10: comment.deleted, and the kind in reaction.created.
create function content.react(account uuid, target_type text, target_id uuid, kind text)
returns void
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  me uuid;
  fresh boolean;
begin
  if react.kind is not null then
    perform moderation.require(moderation.admit('reaction'));
  end if;
  me := graph.me(react.account);
  if react.target_type is null or react.target_type not in ('post', 'comment')
     or react.target_id is null
     or (react.kind is not null
         and not exists (select from content.reaction_kinds k where k.kind = react.kind)) then
    raise exception 'kv:invalid';
  end if;

  if react.kind is null then
    delete from content.reactions r
    where r.target_type = react.target_type and r.target_id = react.target_id
      and r.actor_id = me;
    return;
  end if;

  if not content.target_open_to(react.account, react.target_type, react.target_id) then
    raise exception 'kv:not_found';
  end if;

  insert into content.reactions as r (target_type, target_id, actor_id, kind)
  values (react.target_type, react.target_id, me, react.kind)
  on conflict (target_type, target_id, actor_id)
  do update set kind = excluded.kind, created_at = now()
  where r.kind <> excluded.kind
  returning r.xmax = 0 into fresh;

  if fresh then
    perform kernel.emit('reaction.created', jsonb_build_object(
      'target_type', react.target_type, 'target_id', react.target_id,
      'actor_id', me, 'kind', react.kind));
  end if;
end
$$;

-- Reads -----------------------------------------------------------------------------

-- Comments on a post the caller can see, oldest first, each with its
-- reactions. Page with the last row's created_at and comment_id.
create function content.list_comments(
  account uuid, post uuid, cursor_at timestamptz, cursor_id uuid, page_size integer
)
returns table (
  comment_id uuid, author_actor_id uuid, text text, state text, created_at timestamptz,
  mine boolean, reaction_counts jsonb, my_reaction text
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform identity.require_participant(list_comments.account);
  if list_comments.account is distinct from auth.uid() then
    raise exception 'kv:forbidden';
  end if;
  if list_comments.page_size is null or list_comments.page_size not between 1 and 100
     or (list_comments.cursor_at is null) <> (list_comments.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;
  if not exists (select from content.posts_visible p where p.post_id = list_comments.post) then
    raise exception 'kv:not_found';
  end if;

  return query
  select c.comment_id, c.author_actor_id, c.text, c.state, c.created_at,
    c.account_id = list_comments.account, s.counts, s.mine
  from content.comments c
  cross join lateral content.reaction_summary(list_comments.account, 'comment', c.comment_id) s
  where c.post_id = list_comments.post
    and content.comment_visible_to(list_comments.account, c)
    and (list_comments.cursor_at is null
         or (c.created_at, c.comment_id) > (list_comments.cursor_at, list_comments.cursor_id))
  order by c.created_at, c.comment_id
  limit list_comments.page_size;
end
$$;

-- Counts on a post as the caller sees it; no row when they can't see it.
create function content.post_counts(account uuid, post uuid)
returns table (comment_count integer, reaction_counts jsonb, my_reaction text)
language sql
stable
set search_path = ''
as $$
  select
    (select count(*)::integer from content.comments c
     where c.post_id = post_counts.post and content.comment_visible_to(post_counts.account, c)),
    s.counts, s.mine
  from content.reaction_summary(post_counts.account, 'post', post_counts.post) s
  where exists (select from content.posts_visible p where p.post_id = post_counts.post)
$$;

revoke execute on function
  content.comment_visible_to(uuid, content.comments), content.target_open_to(uuid, text, uuid),
  content.reaction_summary(uuid, text, uuid), content.comment_snapshot(uuid),
  content.comment_set_hidden(uuid, boolean), content.comment_scope(uuid),
  content.comment_owner(uuid), content.add_comment(uuid, uuid, uuid, text),
  content.delete_comment(uuid, uuid), content.react(uuid, text, uuid, text),
  content.list_comments(uuid, uuid, timestamptz, uuid, integer), content.post_counts(uuid, uuid)
from public, anon, authenticated;
grant execute on all functions in schema content to service_role;
grant execute on function content.comment_visible_to(uuid, content.comments) to authenticated;

-- api ---------------------------------------------------------------------------------

insert into kernel.write_rpcs (object) values
  ('api.add_comment(uuid,text,uuid)'),
  ('content.add_comment(uuid,uuid,uuid,text)'),
  ('api.react(text,uuid,text)'),
  ('content.react(uuid,text,uuid,text)')
on conflict do nothing;

create function api.add_comment(post uuid, text text, acting_as uuid)
returns table (comment_id uuid, state text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from content.add_comment(
    auth.uid(), add_comment.acting_as, add_comment.post, add_comment.text);
end
$$;

create function api.delete_comment(comment uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform content.delete_comment(auth.uid(), delete_comment.comment);
end
$$;

create function api.react(target_type text, target_id uuid, kind text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform content.react(auth.uid(), react.target_type, react.target_id, react.kind);
end
$$;

create function api.list_comments(
  post uuid, cursor_at timestamptz default null, cursor_id uuid default null,
  page_size integer default 30
)
returns table (
  comment_id uuid, author_actor_id uuid, text text, state text, created_at timestamptz,
  mine boolean, reaction_counts jsonb, my_reaction text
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
  return query select * from content.list_comments(
    auth.uid(), list_comments.post, list_comments.cursor_at, list_comments.cursor_id,
    list_comments.page_size);
end
$$;

-- get_post now carries the post's counts.
drop function api.get_post(uuid);
create function api.get_post(post uuid)
returns table (
  post_id uuid, author_actor_id uuid, text text, photo_media_ids uuid[], link_url text,
  group_id uuid, content_language text, state text, subject_type text, subject_id uuid,
  subject_preview jsonb, created_at timestamptz, edited_at timestamptz, mine boolean,
  unavailable text, comment_count integer, reaction_counts jsonb, my_reaction text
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
  select g.*, n.comment_count, n.reaction_counts, n.my_reaction
  from content.get_post(auth.uid(), get_post.post) g
  left join lateral content.post_counts(auth.uid(), g.post_id) n on g.post_id is not null;
end
$$;

revoke execute on function
  api.add_comment(uuid, text, uuid), api.delete_comment(uuid), api.react(text, uuid, text),
  api.list_comments(uuid, timestamptz, uuid, integer), api.get_post(uuid)
from public, anon, authenticated;
grant execute on function
  api.add_comment(uuid, text, uuid), api.delete_comment(uuid), api.react(text, uuid, text),
  api.list_comments(uuid, timestamptz, uuid, integer), api.get_post(uuid)
to authenticated, service_role;

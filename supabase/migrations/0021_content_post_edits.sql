-- 0021 post editing with revisions (K47).
--
-- The account behind a post may change its text or content language; photos
-- and group stay as they were. Each edit first copies the text and language
-- it replaces into content.post_revisions, then runs admit and the word filter
-- again like create_post: a blocked term refuses the edit, a held term (or a
-- low trust tier) holds the post. An edit never releases a held post; a
-- moderator does. The edit goes back to screening through post.edited.
--
-- Reports keep their own copy of the subject (moderation.evidence, 0016), so
-- evidence taken before an edit keeps the old text. Revisions are read only by
-- moderators with authority over the post's scope, through get_revisions.

create table content.post_revisions (
  post_id uuid not null references content.posts (post_id) on delete cascade,
  revision integer not null check (revision > 0),
  text text,
  content_language text not null,
  -- When this text was replaced by an edit.
  created_at timestamptz not null default now(),
  primary key (post_id, revision)
);

-- No policies: members reach revisions only through get_revisions.
alter table content.post_revisions enable row level security;
revoke all on content.post_revisions from public, anon, authenticated;
grant select, insert, update, delete on content.post_revisions to service_role;

-- Writes ----------------------------------------------------------------------------

-- Change the text and/or content language of the caller's own post; a null
-- argument keeps that part, an empty text removes it (allowed while the post
-- has a photo or link). A change to nothing keeps no revision and skips admit,
-- so it uses no rate-limit slot; it is still refused where a real edit would
-- be refused for the post itself. The caller must still be able to post as the
-- author: manage the page, belong to the group.
create function content.edit_post(account uuid, post uuid, body text, content_language text)
returns table (post_id uuid, state text, reason text)
language plpgsql
set search_path = ''
as $$
declare
  new_text text := nullif(btrim(edit_post.body), '');
  gate moderation.admission;
  decision text;
  prior content.posts;
  new_lang text;
  new_state text;
  rev integer;
begin
  perform identity.require_participant(edit_post.account);

  select p.* into prior from content.posts p
  where p.post_id = edit_post.post and p.account_id = edit_post.account
  for update;
  -- visible_to also leaves out deleted posts.
  if prior.post_id is null or not content.visible_to(edit_post.account, prior) then
    raise exception 'kv:not_found';
  end if;
  if not coalesce(actors.can_act_as(edit_post.account, prior.author_actor_id), false)
     or (prior.group_id is not null and not groups.can_post(edit_post.account, prior.group_id)) then
    raise exception 'kv:forbidden';
  end if;
  if edit_post.body is null and edit_post.content_language is null then
    raise exception 'kv:invalid';
  end if;

  if edit_post.body is null then
    new_text := prior.text;
  end if;
  new_lang := coalesce(edit_post.content_language, prior.content_language);
  if new_text is not distinct from prior.text and new_lang = prior.content_language then
    return query select prior.post_id, prior.state, null::text;
    return;
  end if;

  gate := moderation.admit('post', nullif(btrim(edit_post.body), ''));
  decision := moderation.require(gate);
  new_state := case when decision = 'hold' or prior.state = 'held' then 'held' else 'published' end;

  select coalesce(max(r.revision), 0) + 1 into rev
  from content.post_revisions r where r.post_id = prior.post_id;
  insert into content.post_revisions (post_id, revision, text, content_language)
  values (prior.post_id, rev, prior.text, prior.content_language);

  update content.posts p
  set text = new_text, content_language = new_lang, state = new_state,
      screening_state = 'pending', edited_at = now()
  where p.post_id = prior.post_id;

  perform kernel.emit('post.edited', jsonb_build_object(
    'post_id', prior.post_id, 'author_actor_id', prior.author_actor_id,
    'group_id', prior.group_id, 'state', new_state, 'revision', rev));

  return query select prior.post_id, new_state,
    case when decision = 'hold' then gate.reason_code end;
exception
  when check_violation or not_null_violation then
    raise exception 'kv:invalid';
end
$$;

-- Reads -----------------------------------------------------------------------------

-- A post's earlier texts, oldest first, for a moderator (or admin) or for
-- whoever has authority over the post's scope (a group's organizers).
-- Organizers reading their group's revisions is a plan default, since spec 4.9
-- makes organizers the group scope's moderators; pending the owner's
-- confirmation. A deleted post's revisions stay readable here.
create function content.get_revisions(account uuid, post uuid)
returns table (revision integer, text text, content_language text, created_at timestamptz)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  scope record;
  authority regprocedure;
  allowed boolean;
begin
  perform identity.require_participant(get_revisions.account);
  if get_revisions.account is distinct from auth.uid() then
    raise exception 'kv:forbidden';
  end if;

  select * into scope from content.post_scope(get_revisions.post);
  allowed := moderation.global_authority(get_revisions.account, null);
  if not allowed and scope.scope_kind is not null then
    select s.authority_fn into authority from moderation.scopes s where s.kind = scope.scope_kind;
    execute format('select %s($1, $2)', authority::regproc)
      into allowed using get_revisions.account, scope.scope_id;
  end if;
  if not coalesce(allowed, false) then
    raise exception 'kv:forbidden';
  end if;
  if scope.scope_kind is null then
    raise exception 'kv:not_found';
  end if;

  return query
  select r.revision, r.text, r.content_language, r.created_at
  from content.post_revisions r
  where r.post_id = get_revisions.post
  order by r.revision;
end
$$;

revoke execute on function
  content.edit_post(uuid, uuid, text, text), content.get_revisions(uuid, uuid)
from public, anon, authenticated;
grant execute on function
  content.edit_post(uuid, uuid, text, text), content.get_revisions(uuid, uuid)
to service_role;

-- api ---------------------------------------------------------------------------------

insert into kernel.write_rpcs (object) values
  ('api.edit_post(uuid,text,text)'),
  ('content.edit_post(uuid,uuid,text,text)')
on conflict do nothing;

create function api.edit_post(
  post uuid, text text default null, content_language text default null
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
  return query select * from content.edit_post(
    auth.uid(), edit_post.post, edit_post.text, edit_post.content_language);
end
$$;

create function api.get_revisions(post uuid)
returns table (revision integer, text text, content_language text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from content.get_revisions(auth.uid(), get_revisions.post);
end
$$;

revoke execute on function api.edit_post(uuid, text, text), api.get_revisions(uuid)
from public, anon, authenticated;
grant execute on function api.edit_post(uuid, text, text), api.get_revisions(uuid)
to authenticated, service_role;

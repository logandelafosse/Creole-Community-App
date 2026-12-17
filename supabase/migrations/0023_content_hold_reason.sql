-- 0023 why content is held, ahead of asynchronous screening (K49).
--
-- A held post or comment now records why it is held (hold_reason): the word
-- filter ('held_term', for a moderator) or the account's low trust tier
-- ('held_for_review', which a screening pass may release; 0024). Comments get
-- a screening state like posts, and both may record a provider error.
--
-- No backfill: no hosted database exists yet, so no held row predates this
-- column. A held row with a null hold_reason is never released by screening
-- and waits for a moderator, which is the safe reading.

alter table content.posts drop constraint posts_screening_state_check;
alter table content.posts add constraint posts_screening_state_check
  check (screening_state in ('pending', 'passed', 'flagged', 'error', 'skipped'));
alter table content.posts add column hold_reason text
  check (hold_reason in ('held_term', 'held_for_review'));

alter table content.comments add column screening_state text not null default 'pending'
  check (screening_state in ('pending', 'passed', 'flagged', 'error', 'skipped'));
alter table content.comments add column hold_reason text
  check (hold_reason in ('held_term', 'held_for_review'));

-- Writes record why content is held --------------------------------------------------
-- Same bodies as before, plus hold_reason. An edit never lifts a 'held_term'
-- hold, and an edit that leaves the text as it was keeps its screening state.

create or replace function content.create_post(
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
     content_language, state, hold_reason)
  values (create_post.acting_as, create_post.account, clean, photos,
          nullif(btrim(create_post.link), ''), create_post."group",
          create_post.content_language, new_state,
          case when new_state = 'held' then gate.reason_code end)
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


create or replace function content.edit_post(account uuid, post uuid, body text, content_language text)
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
      screening_state = case when new_text is distinct from prior.text then 'pending'
                             else prior.screening_state end,
      edited_at = now(),
      -- A word hold stays a word hold; otherwise the newest reason counts.
      hold_reason = case
        when new_state <> 'held' then null
        when prior.hold_reason = 'held_term' then 'held_term'
        when decision = 'hold' then gate.reason_code
        else prior.hold_reason
      end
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

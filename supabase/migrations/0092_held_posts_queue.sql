-- 0092 held posts reach a moderator, who can publish them.
--
-- A post or comment with a word on the hold list was held, but nothing opened a case for
-- it: only its author saw it, and no moderator ever knew. There was also no way out of a
-- hold, because `restore` changed only moderation.hidden_subjects.
--
-- * A word-filter hold (hold_reason 'held_term') now opens a case, or joins the open one,
--   in the same transaction as the write, whichever function wrote it (a new post or
--   comment, an edit, an event's announcing post). The case holds the text as evidence. An
--   edit of a held post adds the new text, so a moderator decides on what would be published.
-- * `restore` (moderation.act) publishes held content, through each type's set_hidden_fn.
--   The publish event goes out again, as after a screening pass. Hide, warn, suspend and
--   dismiss leave held content held.
-- * The evidence for an event's post now has the event's title, description and place;
--   the post itself has no text.
--
-- Unchanged: content held only for the low trust tier ('held_for_review') waits for
-- screening (0024), and held messages stay between the people in the conversation.

-- moderation: a case for content the word filter held ------------------------------------

-- Opens a case or joins the open one, and adds a snapshot when it differs from the case's
-- newest one. clock_timestamp() keeps the order when both come in one transaction.
create function moderation.hold_case(subject_type text, subject_id uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  fn regprocedure;
  snap jsonb;
  the_case uuid := moderation.screening_case(hold_case.subject_type, hold_case.subject_id, false);
begin
  select t.snapshot_fn into fn from moderation.subject_types t where t.type = hold_case.subject_type;
  execute format('select %s($1)', fn::regproc) into snap using hold_case.subject_id;
  if snap is not null and snap is distinct from (
       select e.snapshot from moderation.evidence e where e.case_id = the_case
       order by e.taken_at desc, e.evidence_id desc limit 1) then
    insert into moderation.evidence (case_id, snapshot, taken_at)
    values (the_case, snap, clock_timestamp());
  end if;
  return the_case;
end
$$;

revoke execute on function moderation.hold_case(text, uuid) from public, anon, authenticated;

-- content: evidence -----------------------------------------------------------------------

-- As in 0019, plus the subject's text for a member's post that features one (an event).
create or replace function content.post_snapshot(subject_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  p content.posts;
  fn regprocedure;
  body text;
begin
  select x.* into p from content.posts x
  where x.post_id = post_snapshot.subject_id and x.state <> 'deleted'
    and (auth.uid() is null or content.visible_to(auth.uid(), x));
  if not found then
    return null;
  end if;
  if p.text is null and p.account_id is not null then
    select s.text_fn into fn from content.subject_texts s where s.subject_type = p.subject_type;
    if fn is not null then
      execute format('select %s($1)', fn::regproc) into body using p.subject_id;
    end if;
  end if;
  return jsonb_build_object(
    'post_id', p.post_id, 'author_actor_id', p.author_actor_id, 'text', coalesce(p.text, body),
    'photo_media_ids', to_jsonb(p.photo_media_ids), 'link_url', p.link_url,
    'group_id', p.group_id, 'content_language', p.content_language, 'state', p.state,
    'subject_type', p.subject_type, 'subject_id', p.subject_id);
end
$$;

-- content: a word hold opens a case ------------------------------------------------------

create function content.open_hold_case()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'posts' then
    perform moderation.hold_case('post', new.post_id);
  else
    perform moderation.hold_case('comment', new.comment_id);
  end if;
  return null;
end
$$;

revoke execute on function content.open_hold_case() from public, anon, authenticated;

-- `text` and `subject_preview` are the columns edit_post and revise_subject_post write, so
-- this runs on every edit, also when an event changed only its description.
create trigger posts_held_term
  after insert or update of text, subject_preview on content.posts
  for each row when (new.state = 'held' and new.hold_reason = 'held_term')
  execute function content.open_hold_case();

-- Comments can't be edited.
create trigger comments_held_term
  after insert on content.comments
  for each row when (new.state = 'held' and new.hold_reason = 'held_term')
  execute function content.open_hold_case();

-- content: publishing what was held ------------------------------------------------------

-- Publishes a held post and sends post.published again, now published. False when it
-- isn't held.
create function content.release_post(post uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  p content.posts;
begin
  update content.posts x set state = 'published', hold_reason = null
  where x.post_id = release_post.post and x.state = 'held'
  returning x.* into p;
  if not found then
    return false;
  end if;
  perform kernel.emit('post.published', jsonb_build_object(
    'post_id', p.post_id, 'author_actor_id', p.author_actor_id,
    'group_id', p.group_id, 'state', 'published'));
  return true;
end
$$;

-- As release_post. comment.created tells the post's author only while the post is still
-- open to the commenter and neither has hidden the other.
create function content.release_comment(comment uuid)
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
           and not coalesce(graph.hidden_between(c.author_actor_id, post_actor), true)
        then jsonb_build_array(jsonb_build_object('account', post_account, 'role', 'post_author'))
      else '[]'::jsonb
    end));
  return true;
end
$$;

revoke execute on function content.release_post(uuid), content.release_comment(uuid)
from public, anon, authenticated;

-- A screening pass releases as before (0024), now through the functions above.
create or replace function content.post_screened(subject_id uuid, screening text, release boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  p content.posts;
begin
  update content.posts x set screening_state = post_screened.screening
  where x.post_id = post_screened.subject_id
  returning x.* into p;
  if not coalesce(p.state = 'held' and p.hold_reason = 'held_for_review', false) then
    return false;
  end if;
  return not (post_screened.screening = 'passed' and post_screened.release
              and content.release_post(p.post_id));
end
$$;

create or replace function content.comment_screened(subject_id uuid, screening text, release boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  c content.comments;
begin
  update content.comments x set screening_state = comment_screened.screening
  where x.comment_id = comment_screened.subject_id
  returning x.* into c;
  if not coalesce(c.state = 'held' and c.hold_reason = 'held_for_review', false) then
    return false;
  end if;
  return not (comment_screened.screening = 'passed' and comment_screened.release
              and content.release_comment(c.comment_id));
end
$$;

-- moderation.act calls these with hidden = false only for `restore`.
create or replace function content.post_set_hidden(subject_id uuid, hidden boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not post_set_hidden.hidden then
    perform content.release_post(post_set_hidden.subject_id);
  end if;
end
$$;

create or replace function content.comment_set_hidden(subject_id uuid, hidden boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not comment_set_hidden.hidden then
    perform content.release_comment(comment_set_hidden.subject_id);
  end if;
end
$$;

-- Content already waiting with no case gets one, unless a moderator has hidden it.
do $$
begin
  perform moderation.hold_case('post', p.post_id) from content.posts p
  where p.state = 'held' and p.hold_reason = 'held_term'
    and not moderation.is_hidden('post', p.post_id);
  perform moderation.hold_case('comment', c.comment_id) from content.comments c
  where c.state = 'held' and c.hold_reason = 'held_term'
    and not moderation.is_hidden('comment', c.comment_id);
end
$$;

-- 0096 event posts: an event's announcing post follows its event.
--
-- * content.edit_post refuses a post whose subject is an event (kv:invalid). The
--   organizer changes the event with api.update_event, which keeps the post in step
--   (content.revise_subject_post) and tells the people going.
-- * content.delete_post refuses it (kv:invalid) while the event is on. The organizer
--   calls the event off with api.cancel_event. Its author deletes the post once the
--   event is over, or once it is cancelled and the notice of that has gone out: a
--   notice is made only for people who can still open the post.
-- * That rule is the events module's: content asks the function registered for the
--   subject type in content.subject_texts, as it does for the text to screen.
-- * Unchanged, as they don't go through these two functions: a moderator's or
--   organizer's hide and restore (moderation.hidden_subjects), the account
--   purge (deletes the rows), and a source's own events.
-- * Both functions are written out from their newest versions (0019 and 0023);
--   the grants stay.

-- Whether the author may delete the post about this subject now; null: always.
alter table content.subject_texts add column removable_fn regprocedure;

-- An event's post can go when the event is over, or cancelled with the notice out. An
-- event.cancelled row that is parked (its attempts used up, kernel.mark_failed) no longer
-- holds the post, nor does an event that isn't there.
create function events.removable(event uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select not exists (
    select from events.events e
    where e.event_id = removable.event
      and events.ends(e.starts_at, e.ends_at) >= now()
      and (e.state <> 'cancelled' or exists (
        select from kernel.domain_events d
        where d.event_type = 'event.cancelled' and d.delivered_at is null and d.parked_at is null
          and d.payload ->> 'event_id' = e.event_id::text)))
$$;
revoke execute on function events.removable(uuid) from public, anon, authenticated;

update content.subject_texts set removable_fn = 'events.removable(uuid)' where subject_type = 'event';

create or replace function content.delete_post(account uuid, post uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  gone content.posts;
  fn regprocedure;
  subject uuid;
  removable boolean;
begin
  perform identity.require_participant(delete_post.account);
  -- An event that is on leaves through events.cancel_event, which tells the people going.
  select t.removable_fn, p.subject_id into fn, subject
  from content.posts p join content.subject_texts t on t.subject_type = p.subject_type
  where p.post_id = delete_post.post and p.account_id = delete_post.account
    and p.state <> 'deleted';
  if fn is not null then
    execute format('select %s($1)', fn::regproc) into removable using subject;
    if not removable then
      raise exception 'kv:invalid';
    end if;
  end if;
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
  -- An event changes through events.update_event, which keeps its post in step.
  if prior.subject_type = 'event' then
    raise exception 'kv:invalid';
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

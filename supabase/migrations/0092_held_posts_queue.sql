-- 0092 held posts reach a moderator, who can publish them.
--
-- A post or comment with a word on the hold list was held, but nothing opened a case for
-- it: only its author saw it, and no moderator ever knew. The same went for one held for
-- its author's recent warning while screening is off. There was also no way out of a hold,
-- because `restore` changed only moderation.hidden_subjects.
--
-- * Held content opens a case, or joins the open one, in the same transaction as the
--   write, whichever function wrote it (a new post or comment, an edit, an event's
--   announcing post). The case holds the text as evidence. An edit of a held post adds the
--   new text, whoever made it.
-- * `restore` (moderation.act) publishes held content, through each type's set_hidden_fn.
--   The publish event goes out again, as after a screening pass. Hide, warn, suspend and
--   dismiss leave held content held.
-- * A restore never publishes text the moderator has not read. The caller says what was
--   newest when they read the case ("seen", an evidence taken_at); without it, only the
--   first evidence counts as read. Newer evidence gives kv:conflict, and so does a restore
--   through a closed case while a newer one is open.
-- * A screening pass that releases content held for a recent warning (0024) also closes the
--   case its hold opened, unless a member reported it or a moderator reopened it.
-- * The evidence for an event's post now has the event's title, description, place and
--   link; the post itself has no text.
--
-- Held messages are unchanged: they stay between the people in the conversation.

-- moderation: a case for held content ----------------------------------------------------

-- Opens a case or joins the open one, and adds `snapshot` when it differs from the case's
-- newest one. The caller takes the snapshot, because the registered snapshot_fn gives a
-- member only what they may see (another manager of a page can't read its held post). The
-- open case stays locked, so a decision can't close it before the evidence is in; one that
-- just did leaves no open case, and a new one opens. clock_timestamp() keeps the order when
-- two come in one transaction.
create function moderation.hold_case(subject_type text, subject_id uuid, snapshot jsonb)
returns uuid
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  t moderation.subject_types;
  scope record;
  the_case uuid;
begin
  select x.* into t from moderation.subject_types x where x.type = hold_case.subject_type;
  loop
    select c.case_id into the_case from moderation.cases c
    where c.subject_type = t.type and c.subject_id = hold_case.subject_id and c.state = 'open'
    for update;
    exit when found;
    execute format('select * from %s($1)', t.scope_fn::regproc)
      into scope using hold_case.subject_id;
    insert into moderation.cases (subject_type, subject_id, scope_kind, scope_id)
    values (t.type, hold_case.subject_id, scope.scope_kind, scope.scope_id)
    on conflict (subject_type, subject_id) where state = 'open' do nothing
    returning case_id into the_case;
    if the_case is not null then
      perform kernel.emit('case.opened', jsonb_build_object(
        'case_id', the_case, 'subject_type', t.type,
        'scope_kind', scope.scope_kind, 'scope_id', scope.scope_id));
      exit;
    end if;
  end loop;
  if hold_case.snapshot is distinct from (
       select e.snapshot from moderation.evidence e where e.case_id = the_case
       order by e.taken_at desc, e.evidence_id desc limit 1) then
    insert into moderation.evidence (case_id, snapshot, taken_at)
    values (the_case, hold_case.snapshot, clock_timestamp());
  end if;
  return the_case;
end
$$;

-- Before a restore: refuses one that would publish held text the caller has not read. It
-- locks the subject (screening's text_fn does), then the case: the order an edit takes them
-- in. It says nothing to a caller without authority; moderation.act refuses them.
create function moderation.check_seen(account uuid, target jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  c moderation.cases;
  fn regprocedure;
  newest record;
  seen timestamptz;
begin
  if check_seen.target ? 'case_id' then
    select x.* into c from moderation.cases x
    where x.case_id = (check_seen.target ->> 'case_id')::uuid;
  else
    select x.* into c from moderation.cases x
    where x.subject_type = check_seen.target ->> 'subject_type'
      and x.subject_id = (check_seen.target ->> 'subject_id')::uuid
    order by (x.state = 'open') desc, x.opened_at desc limit 1;
  end if;
  if c.case_id is null
     or not moderation.has_authority(check_seen.account, c.scope_kind, c.scope_id) then
    return;
  end if;
  select s.text_fn into fn from moderation.screening_types s where s.type = c.subject_type;
  if fn is not null then
    execute format('select %s($1)', fn::regproc) using c.subject_id;
  end if;
  select x.* into c from moderation.cases x where x.case_id = c.case_id for update;
  if c.state <> 'open' and exists (
       select from moderation.cases x
       where x.subject_type = c.subject_type and x.subject_id = c.subject_id
         and x.state = 'open') then
    raise exception 'kv:conflict';
  end if;
  -- Newest over all the subject's cases: a later one may hold a later text.
  select e.taken_at, e.snapshot ->> 'state' as state into newest
  from moderation.evidence e join moderation.cases x using (case_id)
  where x.subject_type = c.subject_type and x.subject_id = c.subject_id
  order by e.taken_at desc, e.evidence_id desc limit 1;
  seen := coalesce(
    (check_seen.target ->> 'seen')::timestamptz,
    (select min(e.taken_at) from moderation.evidence e where e.case_id = c.case_id));
  if newest.state = 'held' and newest.taken_at > seen then
    raise exception 'kv:conflict';
  end if;
exception
  when data_exception then
    raise exception 'kv:invalid';
end
$$;

revoke execute on function
  moderation.hold_case(text, uuid, jsonb), moderation.check_seen(uuid, jsonb)
from public, anon, authenticated;

-- As in 0052, plus check_seen.
create or replace function api.act(
  case_or_subject jsonb, action text, note text, until timestamptz default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  if act.action = 'restore' then
    perform moderation.check_seen(auth.uid(), act.case_or_subject);
  end if;
  return moderation.act(auth.uid(), act.case_or_subject, act.action, act.note, act.until);
end
$$;

-- content: evidence -----------------------------------------------------------------------

-- What a moderator reads of a post that features a subject, by subject type. Screening
-- keeps text_fn: an event's link is for people, not for the provider.
alter table content.subject_texts add column review_fn regprocedure;

create function events.review_text(event uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select concat_ws(E'\n', e.title, e.description, e.place, e.online_url)
  from events.events e where e.event_id = review_text.event
$$;
revoke execute on function events.review_text(uuid) from public, anon, authenticated;

update content.subject_texts set review_fn = 'events.review_text(uuid)' where subject_type = 'event';

-- The evidence for a post, whoever asks.
create function content.post_evidence(p content.posts)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  fn regprocedure;
  body text := p.text;
begin
  if body is null and p.account_id is not null then
    select coalesce(s.review_fn, s.text_fn) into fn from content.subject_texts s
    where s.subject_type = p.subject_type;
    if fn is not null then
      execute format('select %s($1)', fn::regproc) into body using p.subject_id;
    end if;
  end if;
  return jsonb_build_object(
    'post_id', p.post_id, 'author_actor_id', p.author_actor_id, 'text', body,
    'photo_media_ids', to_jsonb(p.photo_media_ids), 'link_url', p.link_url,
    'group_id', p.group_id, 'content_language', p.content_language, 'state', p.state,
    'subject_type', p.subject_type, 'subject_id', p.subject_id);
end
$$;
revoke execute on function content.post_evidence(content.posts) from public, anon, authenticated;

-- As in 0019: null when the post is gone, or when a member asks about one they can't see.
create or replace function content.post_snapshot(subject_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select content.post_evidence(p) from content.posts p
  where p.post_id = post_snapshot.subject_id and p.state <> 'deleted'
    and (auth.uid() is null or content.visible_to(auth.uid(), p))
$$;

-- content: a hold opens a case -----------------------------------------------------------

create function content.open_hold_case()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'posts' then
    perform moderation.hold_case('post', new.post_id, content.post_evidence(new));
  else
    -- As comment_snapshot (0020).
    perform moderation.hold_case('comment', new.comment_id, jsonb_build_object(
      'comment_id', new.comment_id, 'post_id', new.post_id,
      'author_actor_id', new.author_actor_id, 'text', new.text, 'state', new.state));
  end if;
  return null;
end
$$;

revoke execute on function content.open_hold_case() from public, anon, authenticated;

-- `text` and `subject_preview` are the columns edit_post and revise_subject_post write, so
-- this runs on every edit, also when an event changed only its description.
create trigger posts_held
  after insert or update of text, subject_preview on content.posts
  for each row when (new.state = 'held')
  execute function content.open_hold_case();

-- Comments can't be edited.
create trigger comments_held
  after insert on content.comments
  for each row when (new.state = 'held')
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

-- A screening pass releases as before (0024), now through the functions above. Both return
-- whether the content is still held, for any reason.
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
  if p.state is distinct from 'held' then
    return false;
  end if;
  return not (post_screened.screening = 'passed' and post_screened.release
              and coalesce(p.hold_reason = 'held_for_review', false)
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
  if c.state is distinct from 'held' then
    return false;
  end if;
  return not (comment_screened.screening = 'passed' and comment_screened.release
              and coalesce(c.hold_reason = 'held_for_review', false)
              and content.release_comment(c.comment_id));
end
$$;

-- As in 0024, plus: once a pass has published the content, the case its hold opened closes.
create or replace function moderation.apply_screening(subject_type text, subject_id uuid, state text)
returns void
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  t moderation.screening_types;
  owner uuid;
  release boolean;
  waits boolean;
  done moderation.cases;
begin
  select * into t from moderation.screening_types x where x.type = apply_screening.subject_type;
  execute format('select %s($1)', (select s.owner_fn::regproc from moderation.subject_types s
                                   where s.type = t.type))
    into owner using apply_screening.subject_id;
  release := not exists (
    select from moderation.sanctions x
    where x.account_id = owner and x.kind = 'suspension'
      and x.starts_at <= now() and x.until > now());
  execute format('select %s($1, $2, $3)', t.apply_fn::regproc)
    into waits using apply_screening.subject_id, apply_screening.state, release;
  if waits and apply_screening.state <> 'error' then
    perform moderation.screening_case(t.type, apply_screening.subject_id, false);
  elsif not waits and apply_screening.state = 'passed'
        and not moderation.is_hidden(t.type, apply_screening.subject_id) then
    update moderation.cases c set state = 'dismissed', closed_at = now()
    where c.subject_type = t.type and c.subject_id = apply_screening.subject_id
      and c.state = 'open'
      and not exists (select from moderation.reports r where r.case_id = c.case_id)
      -- Nor one a moderator has already worked on and reopened.
      and not exists (select from moderation.actions a where a.case_id = c.case_id)
      and (select e.snapshot ->> 'state' from moderation.evidence e where e.case_id = c.case_id
           order by e.taken_at desc, e.evidence_id desc limit 1) = 'held'
    returning c.* into done;
    if done.case_id is not null then
      perform kernel.emit('case.closed', jsonb_build_object(
        'case_id', done.case_id, 'action_id', null, 'scope_kind', done.scope_kind,
        'scope_id', done.scope_id));
    end if;
  end if;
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
  perform moderation.hold_case('post', p.post_id, content.post_snapshot(p.post_id)) from content.posts p
  where p.state = 'held'
    and not moderation.is_hidden('post', p.post_id);
  perform moderation.hold_case('comment', c.comment_id, content.comment_snapshot(c.comment_id))
  from content.comments c
  where c.state = 'held'
    and not moderation.is_hidden('comment', c.comment_id);
end
$$;

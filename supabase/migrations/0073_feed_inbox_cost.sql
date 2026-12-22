-- 0073 cheaper home feed and conversation list at launch volume (#172).
--
-- Same rows, order and cursors as before; only the work per page changes.
--
-- 1. visible_comment_count checked each comment's hidden state with a call to
--    moderation.is_hidden. The same test is now an anti-join on
--    moderation.hidden_subjects, which the planner runs as one join (a post with
--    20,000 comments: 47 ms before, 21 ms after). Post visibility is unchanged:
--    content.visible_to still runs once per post.
--
-- 2. list_conversations counted unread messages by fetching every message of
--    the conversation and filtering after the read position, about 90 % of the
--    page's buffers. The read position's message is now joined once per row, so
--    the count is a range of messages_conversation after it (all messages when
--    nothing was read, as before). The read message cannot be missing: the
--    cursor's foreign key deletes the cursor with it.

create or replace function content.visible_comment_count(viewer uuid, post uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  with c as materialized (
    select c.author_actor_id, count(*) as n
    from content.comments c
    where c.post_id = visible_comment_count.post
      and (c.state = 'published'
           or (c.state = 'held' and c.account_id = visible_comment_count.viewer))
      and not exists (
        select from moderation.hidden_subjects h
        where h.subject_type = 'comment' and h.subject_id = c.comment_id)
    group by c.author_actor_id
  )
  select coalesce(sum(c.n) filter (
           where exists (
               select from actors.actors a
               where a.actor_id = c.author_actor_id and a.status = 'active')
             and not coalesce(graph.hidden_between(
                   (select actors.actor_of(visible_comment_count.viewer)), c.author_actor_id), true)
             and not moderation.is_hidden('profile', c.author_actor_id)), 0)::integer
  from c
  where exists (
      select from content.posts p
      where p.post_id = visible_comment_count.post
        and content.visible_to(visible_comment_count.viewer, p))
$$;

-- As 0039, with the unread count read from the read position on.
create or replace function messaging.list_conversations(account uuid, cursor_at timestamptz, cursor_id uuid)
returns table (
  conversation_id uuid, kind text, other_actor_id uuid, other_name text,
  other_avatar_media_id uuid, last_message_id uuid, last_sender_actor_id uuid,
  last_text text, last_at timestamptz, unread_count integer, title text, closed boolean
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  me uuid := graph.me(list_conversations.account);
begin
  if (list_conversations.cursor_at is null) <> (list_conversations.cursor_id is null) then
    raise exception 'kv:invalid';
  end if;

  return query
  select c.conversation_id, c.kind, o.actor_id,
    case when not moderation.is_hidden('profile', o.actor_id) then mp.display_name end,
    case when not moderation.is_hidden('profile', o.actor_id) then mp.avatar_media_id end,
    l.message_id, l.sender_actor_id, l.text, l.created_at,
    (select count(*)::integer from messaging.messages u
     where u.conversation_id = c.conversation_id and u.sender_actor_id <> me
       and messaging.visible_to(me, u)
       and (u.created_at, u.message_id)
           > (coalesce(rm.created_at, '-infinity'), coalesce(rm.message_id, '00000000-0000-0000-0000-000000000000'))),
    c.title, c.state = 'closed'
  from messaging.participants mine
  join messaging.conversations c on c.conversation_id = mine.conversation_id
  left join lateral (
    select p.actor_id from messaging.participants p
    join actors.actors oa on oa.actor_id = p.actor_id and oa.status = 'active'
    where c.kind = 'direct' and p.conversation_id = c.conversation_id and p.actor_id <> me) o
    on true
  left join actors.member_profiles mp on mp.actor_id = o.actor_id
  cross join lateral (
    select m.* from messaging.messages m
    where m.conversation_id = c.conversation_id and messaging.visible_to(me, m)
    order by m.created_at desc, m.message_id desc limit 1) l
  left join messaging.read_cursors rc
    on rc.conversation_id = c.conversation_id and rc.actor_id = me
  left join messaging.messages rm on rm.message_id = rc.last_read_message_id
  where mine.actor_id = me and mine.left_at is null
    and (c.kind = 'group_chat' or o.actor_id is not null)
    and (list_conversations.cursor_at is null
         or (l.created_at, l.message_id)
            < (list_conversations.cursor_at, list_conversations.cursor_id))
  order by l.created_at desc, l.message_id desc
  limit 20;
end
$$;

-- 0104 released comments: the author of a post in a group hears of a held comment on it once
-- it is published, as the author of any other post does.
--
-- content.release_comment named the post's author as a recipient only while the post was open
-- to the commenter (content.target_open_to). A group answers whether someone may read it only
-- to that person or to the server (groups.may_ask_about), so when a moderator or an organizer
-- published the comment the answer was no for every post in a group, and nobody was told.
--
-- Whether the author may read the post and the comment now, in their group too, is asked by
-- notifications.deliver, which runs on the server. release_comment keeps what it can answer
-- itself: the post is published, and neither the account nor the page that wrote the comment
-- and the post's author are hidden from each other or block each other (0100, unchanged).
--
-- Written out from its newest version (0100); grants stay.

create or replace function content.release_comment(comment uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  c content.comments;
  post_account uuid;
  post_actor uuid;
  post_state text;
begin
  update content.comments x set state = 'published', hold_reason = null
  where x.comment_id = release_comment.comment and x.state = 'held'
  returning x.* into c;
  if not found then
    return false;
  end if;
  select p.account_id, p.author_actor_id, p.state into post_account, post_actor, post_state
  from content.posts p where p.post_id = c.post_id;
  perform kernel.emit('comment.created', jsonb_build_object(
    'comment_id', c.comment_id, 'post_id', c.post_id,
    'author_actor_id', c.author_actor_id, 'state', 'published',
    'recipients', case
      when post_account is not null and post_account <> c.account_id
           and post_state = 'published'
           and not coalesce(
             graph.hidden_between(actors.actor_of(c.account_id), post_actor), true)
           and not coalesce(graph.hidden_between(c.author_actor_id, post_actor), true)
           and not graph.any_block_between(actors.actor_of(c.account_id), post_actor)
           and not graph.any_block_between(c.author_actor_id, post_actor)
        then jsonb_build_array(jsonb_build_object('account', post_account, 'role', 'post_author'))
      else '[]'::jsonb
    end));
  return true;
end
$$;

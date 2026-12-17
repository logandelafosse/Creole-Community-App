-- 0027 comment counts (K50): count the comments a viewer sees on a post with
-- one visibility check of the post, not one per comment.
--
-- content.post_counts (0020) counted with content.comment_visible_to per
-- comment, and comment_visible_to re-checks content.visible_to on the post each
-- time: 20 posts with 100 comments took over a second. visible_comment_count
-- applies comment_visible_to's own checks and checks the post once;
-- supabase/tests/063 shows it counts the same as the per-comment rule.

-- How many comments on `post` the viewer sees: content.comment_visible_to's
-- own checks per comment (published or the viewer's own held, active author,
-- not hidden between them, comment and author profile not hidden), with the
-- post's visibility checked once and the author checks once per author,
-- instead of once per comment.
create function content.visible_comment_count(viewer uuid, post uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  -- Comments per author first (materialized, so the author checks below are
  -- not pushed down to every comment). The author checks sit in the
  -- aggregate's filter, not in a join or a where clause, so they run once per
  -- author row whatever plan the query gets: a join to actors.actors could
  -- re-run them for every actor and author pair (supabase/tests/063).
  with c as materialized (
    select c.author_actor_id, count(*) as n
    from content.comments c
    where c.post_id = visible_comment_count.post
      and (c.state = 'published'
           or (c.state = 'held' and c.account_id = visible_comment_count.viewer))
      and not moderation.is_hidden('comment', c.comment_id)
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

-- As in 0020, with comments counted by visible_comment_count. `rows 1`: it
-- returns at most one row, and the default estimate of 1,000 a call inflated
-- a feed page's plan cost past jit_above_cost.
create or replace function content.post_counts(account uuid, post uuid)
returns table (comment_count integer, reaction_counts jsonb, my_reaction text)
language sql
stable
rows 1
set search_path = ''
as $$
  select content.visible_comment_count(post_counts.account, post_counts.post), s.counts, s.mine
  from content.reaction_summary(post_counts.account, 'post', post_counts.post) s
  where exists (select from content.posts_visible p where p.post_id = post_counts.post)
$$;

revoke execute on function content.visible_comment_count(uuid, uuid)
from public, anon, authenticated;
grant execute on function content.visible_comment_count(uuid, uuid) to service_role;
